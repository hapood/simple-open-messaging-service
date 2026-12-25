import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { afterEach, expect, it, vi } from 'vitest';
import { playgroundConfig } from '../../../playground/playground.config';
import { showcaseProviders } from '../../../playground/showcase-providers';
import { directShowcaseMessages } from '../../../playground/showcase-fixtures';
import { ClientStorage } from '../../services/client-storage';
import { GlobalDialogController } from '../../services/dialog-controller';
import { DialogRef } from '../../services/dialog-lifecycle';
import { HttpItemSource } from '../message-thread/http-item-source';
import { parseSourceMessage } from '../message-thread/source-message';
import type { TombCommit } from '../message-thread/source-tombs';
import { GalleryDialogComponent } from './gallery-dialog.component';

function setup() {
  const events = new Subject<TombCommit>();
  const ref = new DialogRef(
    () => ref.release('close'),
    new AbortController().signal,
  );
  TestBed.configureTestingModule({
    imports: [GalleryDialogComponent],
    providers: [
      ...playgroundConfig.providers,
      ...showcaseProviders,
      GlobalDialogController,
      { provide: DialogRef, useValue: ref },
      { provide: ClientStorage, useValue: { tombstoneCommitted$: events } },
    ],
  }).overrideComponent(GalleryDialogComponent, {
    set: { template: '', imports: [] },
  });
  const fixture = TestBed.createComponent(GalleryDialogComponent);
  const request = {
    threadId: 7,
    seqs: [1, 2, 3],
    selectedSeq: 2,
    attachment: 0,
  };
  fixture.componentRef.setInput('request', request);
  const rows = request.seqs.map((seq) =>
    parseSourceMessage({
      ...directShowcaseMessages[1],
      threadId: 7,
      seq,
      contentType: 'IMAGE',
      content: JSON.stringify({
        name: 'test.png',
        size: 128,
        mimeType: 'image/png',
        url: '/same',
        w: 24,
        h: 16,
      }),
    }),
  );
  const read = vi
    .spyOn(HttpItemSource.prototype, 'readTargets')
    .mockResolvedValue(rows);
  const remove = (seq: number, threadId = 7) =>
    events.next({ threadId, deletions: [{ seq, type: 'USER_RETRACTION' }] });
  return {
    fixture,
    ref,
    remove,
    events,
    read,
    rows,
    page: () => fixture.componentInstance.pages()[0],
  };
}

afterEach(() => vi.restoreAllMocks());

it('preserves the original attachment offset and resource identity within one GALLERY', async () => {
  const { fixture, read, page } = setup();
  const item = {
    kind: 'IMAGE',
    url: '/same',
    name: 'same.png',
    size: 128,
    mimeType: 'image/png',
    w: 24,
    h: 16,
  };
  const row = parseSourceMessage({
    ...directShowcaseMessages[1],
    threadId: 7,
    seq: 2,
    creator: { account: 'Alice', namespaceId: 17 },
    contentType: 'GALLERY',
    content: JSON.stringify({ items: [item, item] }),
  });
  if (row.contentType !== 'GALLERY' || !row.content)
    throw new Error('Expected gallery');
  read.mockResolvedValue([row]);
  fixture.componentRef.setInput('request', {
    threadId: 7,
    seqs: [2],
    selectedSeq: 2,
    attachment: 1,
  });
  fixture.detectChanges();
  await fixture.whenStable();
  expect(page().index).toBe(1);
  expect(page().slides[1].resource).toBe(row.content.items[1]);
  expect(page().slides[1].creator).toBe(row.creator);
  expect(page().slides[1].createdAt).toBe(row.createdAt);
  expect(page().slides[1]).toMatchObject({ seq: 2, attachment: 1 });
});

it('keeps selection by message despite duplicate URLs and closes after the last removal', async () => {
  const { fixture, ref, remove, events, page } = setup();
  fixture.detectChanges();
  await fixture.whenStable();
  expect(page().index).toBe(1);
  remove(2, 8);
  expect(page().slides).toHaveLength(3);
  remove(1);
  expect(page().slides[page().index].seq).toBe(2);
  remove(2);
  expect(page().slides[page().index].seq).toBe(3);
  remove(3);
  expect(ref.closed).toBe(true);
  expect(events.observed).toBe(false);
});

it('does not revive an attachment removed while the independent read is pending', async () => {
  const { fixture, ref, remove, read, rows, page } = setup();
  let resolve!: (value: typeof rows) => void;
  const pending = new Promise<typeof rows>((done) => {
    resolve = done;
  });
  read.mockReturnValue(pending);
  fixture.detectChanges();
  remove(2);
  resolve(rows);
  await pending;
  expect(page()).toBeUndefined();
  expect(ref.closed).toBe(true);
});
