import { computed, effect, inject, Injectable, signal } from '@angular/core';
import { WebdbService } from './webdb.service';
import { isAndroidNative, isTauri } from './runtime';

import type { AccountComposerDraft } from '../../../../shared/account-state';

@Injectable({ providedIn: 'root' })
export class ComposerDraftService {
  private readonly webdb = inject(WebdbService);
  private readonly draftsState = signal<
    ReadonlyMap<number, AccountComposerDraft>
  >(new Map());
  private hydrated = false;
  private writeRevision = 0;
  private persistTail: Promise<void> = Promise.resolve();

  readonly drafts = this.draftsState.asReadonly();
  readonly threadIds = computed(
    () => new Set(Array.from(this.draftsState().keys())),
  );

  constructor() {
    effect(() => {
      if (
        (!isTauri() || isAndroidNative()) &&
        this.webdb.ready() &&
        !this.hydrated
      ) {
        this.hydrated = true;
        void this.restore();
      }
      if (!this.webdb.ready()) {
        this.hydrated = false;
        this.draftsState.set(new Map());
      }
    });
  }

  get(threadId: number): AccountComposerDraft | undefined {
    return this.draftsState().get(threadId);
  }

  // TODO: Return an explicit persistence outcome to the composer blur operation.
  // Capture account/session identity when enqueueing, not when a delayed write runs.
  // After successful commit, publish affected thread identity for the conversation
  // preview projection to reread the database; never publish success from draftsState.
  // Clear follows the same commit-notification path. A failed save must remain
  // retryable, not silently marked saved. Preserve admission snapshot identity guards.
  // Preview rereads must reject stale account/results and use the existing preview
  // refresh/descending cube transition, not a separate draft display event chain.
  save(draft: AccountComposerDraft): void {
    if (isTauri() && !isAndroidNative()) return;
    this.writeRevision++;
    const next = new Map(this.draftsState());
    if (draft.plainText.trim()) next.set(draft.threadId, draft);
    else next.delete(draft.threadId);
    this.draftsState.set(next);
    void this.persist(next).catch(() => undefined);
  }

  clear(threadId: number): void {
    if ((isTauri() && !isAndroidNative()) || !this.draftsState().has(threadId))
      return;
    this.writeRevision++;
    const next = new Map(this.draftsState());
    next.delete(threadId);
    this.draftsState.set(next);
    void this.persist(next).catch(() => undefined);
  }

  /** Admission may finish after navigation saved the draft. Never remove a replacement snapshot. */
  clearIfCurrent(threadId: number, snapshot: AccountComposerDraft): boolean {
    if (this.get(threadId) !== snapshot) return false;
    this.clear(threadId);
    return true;
  }

  private async restore(): Promise<void> {
    const revision = this.writeRevision;
    const value = (await this.webdb.readAccountState()).composerDrafts;
    if (
      !this.hydrated ||
      revision !== this.writeRevision ||
      !Array.isArray(value)
    )
      return;
    const drafts = new Map<number, AccountComposerDraft>();
    for (const item of value) {
      if (!isComposerDraft(item) || !item.plainText.trim()) continue;
      drafts.set(item.threadId, item);
    }
    this.draftsState.set(drafts);
  }

  private persist(
    drafts: ReadonlyMap<number, AccountComposerDraft>,
  ): Promise<void> {
    const value = Array.from(drafts.values());
    // Native input can publish on every keystroke. Serialize writes so a slow
    // earlier snapshot cannot overwrite a later edit or a successful send.
    this.persistTail = this.persistTail
      .catch(() => undefined)
      .then(() => this.webdb.writeComposerDrafts(value));
    return this.persistTail;
  }
}

function isComposerDraft(value: unknown): value is AccountComposerDraft {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<AccountComposerDraft>;
  return (
    typeof item.threadId === 'number' &&
    typeof item.html === 'string' &&
    typeof item.plainText === 'string' &&
    typeof item.updatedAt === 'number'
  );
}
