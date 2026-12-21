import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { ComposerDraftService } from './composer-draft.service';
import { ClientStorage } from './client-storage';

describe('ComposerDraftService', () => {
  it('conditionally clears only the exact saved snapshot, not an identical newer revision', async () => {
    const writeComposerDrafts = vi.fn().mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        ComposerDraftService,
        {
          provide: ClientStorage,
          useValue: { ready: signal(false), writeComposerDrafts },
        },
      ],
    });
    const drafts = TestBed.inject(ComposerDraftService);
    const snapshot = {
      threadId: 42,
      plainText: 'hello',
      html: 'hello',
      updatedAt: 1,
    };
    drafts.save(snapshot);
    const newer = { ...snapshot };
    drafts.save(newer);
    expect(drafts.clearIfCurrent(42, snapshot)).toBe(false);
    expect(drafts.get(42)).toBe(newer);
    expect(drafts.clearIfCurrent(99, newer)).toBe(false);
    expect(drafts.clearIfCurrent(42, newer)).toBe(true);
    expect(drafts.get(42)).toBeUndefined();
    await vi.waitFor(() =>
      expect(writeComposerDrafts).toHaveBeenCalledTimes(3),
    );
    expect(writeComposerDrafts.mock.calls[2][0]).toEqual([]);
  });

  it('serializes rapid saves so a slow first write cannot replace the latest draft', async () => {
    let releaseFirst!: () => void;
    const first = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const writeComposerDrafts = vi
      .fn()
      .mockImplementationOnce(() => first)
      .mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        ComposerDraftService,
        {
          provide: ClientStorage,
          useValue: { ready: signal(false), writeComposerDrafts },
        },
      ],
    });
    const drafts = TestBed.inject(ComposerDraftService);
    const draft = (plainText: string) => ({
      threadId: 42,
      plainText,
      html: plainText,
      updatedAt: Date.now(),
    });
    drafts.save(draft('first'));
    drafts.save(draft('second'));
    await vi.waitFor(() =>
      expect(writeComposerDrafts).toHaveBeenCalledTimes(1),
    );
    releaseFirst();
    await vi.waitFor(() =>
      expect(writeComposerDrafts).toHaveBeenCalledTimes(2),
    );
    expect(writeComposerDrafts.mock.calls[1][0]).toEqual([
      expect.objectContaining({ plainText: 'second' }),
    ]);
  });
});
