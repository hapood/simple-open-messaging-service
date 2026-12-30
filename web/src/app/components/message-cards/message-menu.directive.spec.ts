import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ExclusiveMenuService } from '../../services/exclusive-menu.service';
import {
  MessageEntryDirective,
  type MessageTombs,
} from './message-entry.directive';
import { MessageMenuDirective } from './message-menu.directive';
import { ToastService } from '../../services/toast.service';
import { PLATFORM } from '../../services/platform-bridge';
import { MessageClipboard } from '../message-thread/message-clipboard.service';
import type {
  AlbumEntry,
  MessageEntry,
} from '../../lib/chat-box/chatbox-entry.contract';
import { signal } from '@angular/core';
import { parseSourceMessage } from '../message-thread/source-message';

@Component({
  selector: 'test-row',
  template: 'row',
  hostDirectives: [
    { directive: MessageEntryDirective, inputs: ['bindingSignal', 'tombs'] },
  ],
})
class TestRow {}

function message(seq: number) {
  return parseSourceMessage({
    seq,
    threadId: 1,
    contentType: 'IMAGE',
    content: '{}',
    originSeq: null,
    profileRev: 1,
    namespaceId: 0,
    profileNamespaceId: 0,
    publisherNamespaceId: 0,
    creator: { account: 'me', namespaceId: 0 },
    createdAt: 1,
    updatedAt: 1,
    isDeleted: false,
    localState: 'READY',
  });
}
@Component({
  imports: [TestRow, MessageMenuDirective],
  template: `<test-row
    [messageMenu]="entry"
    [selecting]="false"
    [bindingSignal]="binding.signal"
    [tombs]="tombs"
    (menuSelection)="select($event)"
  />`,
})
class Host {
  readonly binding = new AbortController();
  readonly tombs = new Subject<MessageTombs>();
  readonly select = vi.fn();
  entry: AlbumEntry | MessageEntry = {
    kind: 'album',
    messages: [message(3), message(5)],
    renderId: 'r',
    view: { isShowHead: false, hasAvatarColumn: false, isGroupStart: true, groupPosition: 'single' },
    selections: signal(new Set<number>()),
  };
}
function mount(text?: string) {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const toast = { info: vi.fn(), warn: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      { provide: PLATFORM, useValue: { clipboard: { writeText } } },
      { provide: ToastService, useValue: toast },
      {
        provide: TranslocoService,
        useValue: {
          translate: (key: string) =>
            key === 'chat.selection.multiSelect' ? 'Select multiple' : key,
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(Host);
  const host = fixture.componentInstance;
  if (text)
    host.entry = {
      ...host.entry,
      kind: 'message',
      message: { ...message(3), contentType: 'PURE_TEXT', content: { text } },
    };
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  const row = root.querySelector('test-row')!;
  const open = () =>
    row.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 15,
        clientY: 30,
      }),
    );
  const button = () =>
    document.querySelector<HTMLButtonElement>('[popover="manual"] button');
  return {
    fixture,
    row,
    open,
    button,
    host: fixture.componentInstance,
    writeText,
    toast,
  };
}
describe('exclusive message menus', () => {
  it('copies decoded text, not wire JSON, and rejects stale menu actions', async () => {
    const { host, button, open, writeText, toast } = mount('hello');
    open();
    expect(button()?.textContent).toBe('chat.selection.copy');
    button()!.click();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('hello');
    expect(toast.info).toHaveBeenCalledOnce();
    open();
    const old = button()!;
    host.tombs.next(new Map([[3, 'USER_RETRACTION']]));
    old.click();
    expect(writeText).toHaveBeenCalledOnce();
  });

  it('does not copy a changed selection or report success on clipboard failure', async () => {
    const { writeText, toast } = mount();
    const clipboard = TestBed.inject(MessageClipboard);
    let valid = true;
    const pending = clipboard.copySelection(
      async () => [message(3)],
      () => valid,
    );
    valid = false;
    expect(await pending).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
    writeText.mockRejectedValueOnce(new Error('denied'));
    expect(
      await clipboard.copySelection(
        async () => [message(3)],
        () => true,
      ),
    ).toBe(false);
    expect(toast.warn).toHaveBeenCalledOnce();
    expect(toast.info).not.toHaveBeenCalled();
  });
  it('closes a predecessor once, ignores its stale release and handles outside clicks', () => {
    const service = TestBed.inject(ExclusiveMenuService);
    const a = vi.fn(),
      b = vi.fn();
    const stale = service.register(a);
    service.register(b);
    stale();
    expect(a).toHaveBeenCalledOnce();
    expect(b).not.toHaveBeenCalled();
    document.body.click();
    document.body.click();
    expect(b).toHaveBeenCalledOnce();
  });
  it('dismisses on a member tomb, excludes deleted seqs and releases on abort', () => {
    const { open, button, host } = mount();
    const byLabel = (label: string) =>
      Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[popover="manual"] button',
        ),
      ).find((item) => item.textContent === label);
    open();
    expect(byLabel('Select multiple')).toBeDefined();
    host.tombs.next(new Map([[3, 'USER_RETRACTION']]));
    expect(button()).toBeNull();
    open();
    byLabel('Select multiple')!.click();
    expect(host.select).toHaveBeenCalledExactlyOnceWith([5]);
    expect(button()).toBeNull();
    open();
    host.binding.abort();
    open();
    expect(button()).toBeNull();
  });
  it('closes on Escape and unmount', () => {
    const { fixture, open, button } = mount();
    open();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(button()).toBeNull();
    open();
    expect(button()).not.toBeNull();
    fixture.destroy();
    expect(button()).toBeNull();
  });
  it('suppresses a trailing click and contextmenu after long press', () => {
    const { row, button } = mount();
    vi.useFakeTimers();
    try {
      row.dispatchEvent(
        new PointerEvent('pointerdown', {
          isPrimary: true,
          pointerType: 'touch',
        }),
      );
      vi.advanceTimersByTime(500);
      const first = button();
      expect(first).not.toBeNull();
      row.dispatchEvent(new PointerEvent('pointerup'));
      row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
      expect(button()).toBe(first);
    } finally {
      vi.useRealTimers();
    }
  });
});
