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
      text: 'hello [@Alice](somfp://user/0/alice)',
      updatedAt: 1,
    };
    await drafts.save(snapshot);
    expect(drafts.displayText(42)).toBe('hello @Alice');
    const newer = { ...snapshot };
    await drafts.save(newer);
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

  it('serializes rapid saves and updates committed preview only after durable commit', async () => {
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
    const committedThreads: number[] = [];
    drafts.committed$.subscribe((id) => committedThreads.push(id));

    const draft = (text: string) => ({
      threadId: 42,
      text,
      updatedAt: Date.now(),
    });
    const p1 = drafts.save(draft('first'));
    const p2 = drafts.save(draft('second'));
    // Before durable commit finishes, draftsState preview is not prematurely published.
    expect(drafts.displayText(42)).toBe('');
    expect(drafts.get(42)?.text).toBe('second');

    await vi.waitFor(() =>
      expect(writeComposerDrafts).toHaveBeenCalledTimes(1),
    );
    releaseFirst();
    await Promise.all([p1, p2]);
    expect(writeComposerDrafts).toHaveBeenCalledTimes(2);
    expect(writeComposerDrafts.mock.calls[1][0]).toEqual([
      expect.objectContaining({ text: 'second' }),
    ]);
    expect(drafts.displayText(42)).toBe('second');
    expect(committedThreads).toEqual([42, 42]);
  });

  it('retains a quote-only draft even when text is empty', async () => {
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
    await drafts.save({
      threadId: 9,
      text: '',
      quote: { seq: 15 },
      updatedAt: 10,
    });
    expect(drafts.get(9)).toEqual({
      threadId: 9,
      text: '',
      quote: { seq: 15 },
      updatedAt: 10,
    });
    expect(writeComposerDrafts).toHaveBeenCalledWith([
      { threadId: 9, text: '', quote: { seq: 15 }, updatedAt: 10 },
    ]);
  });
});
