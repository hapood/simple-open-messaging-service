import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { Subject, of } from 'rxjs';
import { it, expect, vi } from 'vitest';
import { MediaFileProgressService } from '../../../services/media-file-progress.service';
import { parseSourceMessage } from '../../message-thread/source-message';
import { MediaRowComponent } from './media-row.component';
import {
  excludeTombs,
  toggleSelectedSeqs,
} from '../../../lib/chat-box/message-selection';
import type { MessageTombs } from '../message-entry.directive';

function mount(gallery: boolean) {
  TestBed.configureTestingModule({
    imports: [
      MediaRowComponent,
      TranslocoTestingModule.forRoot({
        langs: { en: {} },
        translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
      }),
    ],
    providers: [
      {
        provide: MediaFileProgressService,
        useValue: { observe: () => of({ status: 'pending' }) },
      },
    ],
  });
  const fixture = TestBed.createComponent(MediaRowComponent);
  const row = fixture.componentInstance;
  const selection = signal<ReadonlySet<number>>(new Set([100]));
  const tombs = new Subject<MessageTombs>();
  tombs.subscribe((batch) =>
    selection.update((current) => excludeTombs(current, batch)),
  );
  const item = {
    kind: 'IMAGE',
    url: '/same',
    name: 'name',
    size: 2,
    mimeType: 'image/png',
    w: 50,
    h: 50,
  };
  const message = (seq: number) =>
    parseSourceMessage({
      seq,
      threadId: 1,
      contentType: gallery ? 'GALLERY' : 'IMAGE',
      content: JSON.stringify(gallery ? { items: Array(8).fill(item) } : item),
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
  const entry = gallery
    ? { kind: 'message', message: message(7) }
    : { kind: 'album', messages: [message(7), message(9), message(12)] };
  fixture.componentRef.setInput('entry', {
    ...entry,
    renderId: 'a',
    selections: selection,
    view: { isShowHead: false, hasAvatarColumn: false, groupPosition: 'single', isGroupStart: true },
  });
  fixture.componentRef.setInput('selectionMode', true);
  fixture.componentRef.setInput('bindingSignal', new AbortController().signal);
  fixture.componentRef.setInput('tombs', tombs);
  row.selectionChange.subscribe((seqs) =>
    selection.update((current) => toggleSelectedSeqs(current, seqs)),
  );
  const open = vi.fn();
  row.openGallery.subscribe(open);
  const changes = vi.fn();
  row.entryChange.subscribe(changes);
  fixture.detectChanges();
  const host: HTMLElement = fixture.nativeElement;
  const box = host.querySelector<HTMLInputElement>('input')!;
  return { fixture, selection, host, box, tombs, open, changes };
}

it.each([true, false])('does not select outside selection mode (gallery: %s)', gallery => {
  const { fixture, selection, host, open } = mount(gallery);
  fixture.componentRef.setInput('selectionMode', false);
  fixture.detectChanges();
  expect(host.querySelector('.media-row-select, .msg-media-select-indicator')).toBeNull();
  expect(host.classList.contains('cb-message--selection-mode')).toBe(false);
  fixture.componentInstance.toggleRow();
  host.querySelector<HTMLElement>(gallery ? '.msg-gallery-row' : 'app-album-media-cell')!.click();
  expect(open).toHaveBeenCalledExactlyOnceWith({
    seqs: gallery ? [7] : [7, 9, 12], selectedSeq: 7, attachment: 0,
  });
  expect(selection()).toEqual(new Set([100]));
});

it('selects the entire GALLERY as one seq even with repeated and overflow attachments', () => {
  const { fixture, selection, host, box, tombs, open } = mount(true);
  host.querySelector<HTMLButtonElement>('.msg-gallery-row')!.click();
  fixture.detectChanges();
  expect(selection()).toEqual(new Set([100, 7]));
  expect(box.checked).toBe(true);
  expect(box.indeterminate).toBe(false);
  tombs.next(new Map([[7, 'USER_RETRACTION']]));
  expect(selection()).toEqual(new Set([100]));
  box.click();
  expect(selection()).toEqual(new Set([100]));
  expect(open).not.toHaveBeenCalled();
});

it('derives mixed and full states and fences tombed members before structural replacement', () => {
  const { fixture, selection, host, box, tombs, changes, open } = mount(false);
  const cells = host.querySelectorAll<HTMLElement>('app-album-media-cell');
  cells[1].click();
  fixture.detectChanges();
  expect(selection()).toEqual(new Set([100, 9]));
  expect(box.indeterminate).toBe(true);
  expect(host.classList.contains('cb-message--partially-selected')).toBe(true);
  expect(cells[1].classList.contains('msg-media-cell--selected')).toBe(true);
  expect(cells[1].querySelector('.msg-media-select-indicator svg')).not.toBeNull();
  expect(getComputedStyle(host.querySelector('.msg-row')!, '::before').borderRadius).toBe('50%');
  expect(getComputedStyle(cells[1].querySelector('.msg-media-select-indicator')!).right).toBe('8px');
  box.click();
  fixture.detectChanges();
  expect(box.checked).toBe(true);
  expect(selection()).toEqual(new Set([100, 7, 9, 12]));
  tombs.next(new Map([[9, 'USER_RETRACTION']]));
  expect(selection()).toEqual(new Set([100, 7, 12]));
  cells[1].click();
  fixture.detectChanges();
  expect(selection()).toEqual(new Set([100, 7, 12]));
  expect(box.checked).toBe(true);
  box.click();
  fixture.detectChanges();
  expect(selection()).toEqual(new Set([100]));
  box.click();
  fixture.detectChanges();
  expect(selection()).toEqual(new Set([100, 7, 12]));
  tombs.next(new Map([[7, 'MODERATION_REMOVAL']]));
  expect(changes).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: 'replace',
      items: [expect.objectContaining({ seq: 12 })],
    }),
  );
  tombs.next(new Map([[12, 'USER_RETRACTION']]));
  expect(changes).toHaveBeenLastCalledWith({ kind: 'remove', renderId: 'a' });
  expect(selection()).toEqual(new Set([100]));
  expect(open).not.toHaveBeenCalled();
});
