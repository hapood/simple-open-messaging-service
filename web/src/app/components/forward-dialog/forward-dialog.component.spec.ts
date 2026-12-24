import { signal } from '@angular/core';
import { Subject } from 'rxjs';
import type { MessageTombs } from '../message-cards/message-entry.directive';
import type { ForwardTargets } from '../message-thread/forward-targets';
import type { SourceMessage } from '../message-thread/source-message';
import { TestBed } from '@angular/core/testing';
import { provideTransloco } from '@jsverse/transloco';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import { DialogRef } from '../../services/dialog-lifecycle';
import { ConversationService } from '../../services/conversation.service';
import { ForwardDialogComponent } from './forward-dialog.component';

import { ForwardRecentTargetsService } from '../../services/forward-recent-targets.service';
import { LinkCardGenerationService } from '../../services/link-card-generation.service';
import { LinkCardService } from '../../services/link-card.service';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { SessionStateService } from '../../services/session-state.service';
import { UserService } from '../../services/user.service';
import type { ForwardMessageItem } from '../forward-message-card/forward-message-card.component';

describe('ForwardDialogComponent session identity', () => {
  function setup() {
    const close = vi.fn();
    const account = { userId: 1, account: 'me', namespaceId: 0 };
    const sessionProfile = signal<{ name: string } | undefined>(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: UserService, useValue: { sessionProfile } },
        {
          provide: SessionStateService,
          useValue: { account: signal(account) },
        },
        { provide: ConversationService, useValue: { items: () => [] } },
        {
          provide: DialogRef,
          useValue: new DialogRef(close, new AbortController().signal),
        },
        {
          provide: ForwardRecentTargetsService,
          useValue: { read: async () => [], remember: vi.fn() },
        },
        {
          provide: SessionLifecycleService,
          useValue: { capture: () => ({}), isCurrent: () => true },
        },
        { provide: LinkCardService, useValue: {} },
        { provide: LinkCardGenerationService, useValue: {} },
        provideTransloco({
          config: { availableLangs: ['en'], defaultLang: 'en' },
          loader: InlineTranslocoLoader,
        }),
      ],
    });
    const fixture = TestBed.createComponent(ForwardDialogComponent);
    fixture.componentInstance.selectForwardMode('DIRECT');
    function preview(original: ForwardMessageItem['original']) {
      const item: ForwardMessageItem = {
        id: 1,
        name: 'Peer',
        summary: 'Attachment',
        original,
      };
      fixture.componentRef.setInput('messages', [item]);
      fixture.detectChanges();
      const element: HTMLElement = fixture.nativeElement;
      return element.querySelector('.forward-dialog__direct-preview')
        ?.textContent;
    }
    return { fixture, preview, sessionProfile, close };
  }

  const metadata = {
    creator: { account: 'peer', namespaceId: 0 },
    namespaceId: 0,
    publisherNamespaceId: 0,
    profileNamespaceId: 0,
    profileRev: 1,
    seq: 1,
    originSeq: null,
    threadId: 2,
    isDeleted: false,
    localState: 'READY',
    createdAt: new Date(2026, 0, 1, 12, 34).getTime(),
    updatedAt: 0,
  } as const;

  it('previews parsed text with account identity before self display is hydrated', () => {
    const { fixture, preview, sessionProfile } = setup();
    const text = preview({
      ...metadata,
      contentType: 'PURE_TEXT',
      content: { text: 'hello' },
    });
    expect(text).toContain('hello');
    expect(text).toContain('12:34');
    expect(fixture.componentInstance.directPreview()?.sender).toBe('me');
    sessionProfile.set({ name: 'My display name' });
    expect(fixture.componentInstance.directPreview()?.sender).toBe(
      'My display name',
    );
    sessionProfile.set(undefined);
    expect(fixture.componentInstance.directPreview()?.sender).toBe('me');
  });

  function live(seqs: readonly number[]) {
    const { fixture, close } = setup();
    const component = fixture.componentInstance;
    const tombs = new Subject<MessageTombs>();
    const owner = new AbortController();
    let resolve!: (rows: readonly SourceMessage[]) => void;
    const promise = new Promise<readonly SourceMessage[]>((done) => {
      resolve = done;
    });
    const delivery = { promise, resolve };
    const read = vi.fn((_signal: AbortSignal) => {
      expect(tombs.observed).toBe(true);
      return delivery.promise;
    });
    fixture.componentRef.setInput('targets', {
      threadId: 2,
      seqs,
      tombs,
      signal: owner.signal,
      read,
    } satisfies ForwardTargets);
    component.selectedThreadIds.set(new Set([9]));
    fixture.detectChanges();
    expect(read).toHaveBeenCalledOnce();
    expect(component.canConfirm()).toBe(false);
    return { fixture, component, close, tombs, owner, delivery, read };
  }

  function row(seq: number): SourceMessage {
    return {
      ...metadata,
      seq,
      contentType: 'PURE_TEXT',
      content: { text: `row ${seq}` },
    };
  }

  it.each([{ seqs: [3] }, { seqs: [3, 5] }])(
    'keeps history mode for $seqs when one message remains',
    async ({ seqs }) => {
      const [first, second] = seqs;
      const { component, delivery, tombs, close } = live(seqs);
      component.selectForwardMode('HISTORY');
      delivery.resolve(seqs.map(row));
      await delivery.promise;
      if (second !== undefined)
        tombs.next(new Map([[second, 'USER_RETRACTION']]));
      expect(component.effectiveForwardMode()).toBe('HISTORY');
      component.confirm();
      expect(close).toHaveBeenCalledWith(
        expect.objectContaining({ mode: 'HISTORY', sourceSeqs: [first] }),
      );
    },
  );

  it('keeps the direct entry send-only even with multiple messages', async () => {
    const { fixture, component, delivery, close } = live([3, 5]);
    fixture.componentRef.setInput('kind', 'DIRECT_FORWARD');
    component.selectForwardMode('HISTORY');
    delivery.resolve([row(3), row(5)]);
    await delivery.promise;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-split-button')).toBeNull();
    component.confirm();
    expect(close).toHaveBeenCalledWith(expect.objectContaining({mode:'DIRECT', sourceSeqs:[3,5]}));
  });

  it('filters in-flight and later tombs and confirms only surviving requested coordinates', async () => {
    const { component, delivery, tombs, close } = live([3, 5, 8, 10]);
    tombs.next(new Map([[5, 'USER_RETRACTION']]));
    delivery.resolve([row(10), row(8), row(5), row(3), row(2)]);
    await delivery.promise;
    expect(component.messages().map((item) => item.summary)).toEqual([
      'row 3',
      'row 8',
      'row 10',
    ]);
    tombs.next(new Map([[3, 'MODERATION_REMOVAL']]));
    expect(component.directPreview()?.summary).toBe('row 8');
    component.confirm();
    expect(close).toHaveBeenCalledWith({
      threadIds: [9],
      sourceSeqs: [8, 10],
      messages: [],
      mode: 'DIRECT',
    });
  });

  it('blocks missing members until tombed and disables an empty selection', async () => {
    const { component, fixture, delivery, tombs, close } = live([3, 5]);
    delivery.resolve([row(3), { ...row(5), threadId: 99 }]);
    await delivery.promise;
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('[role=alert]')).not.toBeNull();
    component.confirm();
    expect(close).not.toHaveBeenCalled();
    tombs.next(new Map([[5, 'USER_RETRACTION']]));
    expect(component.canConfirm()).toBe(true);
    tombs.next(new Map([[3, 'USER_RETRACTION']]));
    expect(component.canConfirm()).toBe(false);
    expect(component.messages()).toEqual([]);
  });

  it('shows only a localized label for system events without converting them', async () => {
    const { fixture, component, delivery } = live([1]);
    delivery.resolve([
      {
        ...metadata,
        contentType: 'SYSTEM',
        content: { type: 'GROUP_DISSOLVED' },
      },
    ]);
    await fixture.whenStable();
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('.preview-text')?.textContent).toBe(
      '[System message]',
    );
    expect(component.directPreview()?.original.contentType).toBe('SYSTEM');
  });

  it.each(['destroy', 'abort', 'release'])(
    'cancels and ignores stale delivery on %s',
    async (reason) => {
      const { fixture, component, delivery, owner, read, tombs } = live([1]);
      if (reason === 'destroy') fixture.destroy();
      else if (reason === 'abort') owner.abort();
      else TestBed.inject(DialogRef).release('close');
      expect(read.mock.calls[0][0].aborted).toBe(true);
      expect(tombs.observed).toBe(false);
      delivery.resolve([row(1)]);
      await delivery.promise;
      expect(component.messages()).toEqual([]);
      expect(component.canConfirm()).toBe(false);
    },
  );

  it('uses adaptive presentation so compact screens expand to a full-screen page with top-right actions', () => {
    expect(ForwardDialogComponent.presentation.layout).toBe('adaptive');
  });

  it('uses the supplied summary rather than the attachment payload', () => {
    const { preview } = setup();
    const text = preview({
      ...metadata,
      contentType: 'FILE',
      content: {
        url: '/private',
        name: 'raw payload',
        size: 10,
        mimeType: 'text/plain',
      },
    });
    expect(text).toContain('Attachment');
    expect(text).not.toContain('raw payload');
  });
});
