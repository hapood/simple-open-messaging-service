import { computed, effect, inject, Injectable, signal } from '@angular/core';
import { Subject } from 'rxjs';
import type { AccountComposerDraft } from '../../../../shared/account-state';
import { composerCanonicalToDisplayText } from '../../../../shared/composer-codec';
import { ClientStorage } from './client-storage';
import { SessionLifecycleService, type SessionWorkScope } from './session-lifecycle.service';

@Injectable({ providedIn: 'root' })
export class ComposerDraftService {
  private readonly webdb = inject(ClientStorage);
  private readonly lifecycle = inject(SessionLifecycleService, { optional: true });
  private readonly draftsState = signal<
    ReadonlyMap<number, AccountComposerDraft>
  >(new Map());
  private readonly workingDrafts = new Map<number, AccountComposerDraft>();
  private workingPopulated = false;
  private readonly committed = new Subject<number>();
  /** Fires with the affected threadId only after a durable save or clear commits. */
  readonly committed$ = this.committed.asObservable();
  private hydrated = false;
  private writeRevision = 0;
  private persistTail: Promise<void> = Promise.resolve();

  readonly drafts = this.draftsState.asReadonly();
  readonly threadIds = computed(
    () => new Set(Array.from(this.draftsState().keys())),
  );

  constructor() {
    effect(() => {
      if (this.webdb.ready() && !this.hydrated) {
        this.hydrated = true;
        void this.restore();
      }
      if (!this.webdb.ready()) {
        this.hydrated = false;
        this.workingPopulated = false;
        this.workingDrafts.clear();
        this.draftsState.set(new Map());
      }
    });
  }

  get(threadId: number): AccountComposerDraft | undefined {
    return this.workingPopulated
      ? this.workingDrafts.get(threadId)
      : this.draftsState().get(threadId);
  }

  displayText(threadId: number): string {
    const draft = this.draftsState().get(threadId);
    if (!draft) return '';
    return composerCanonicalToDisplayText(draft.text).trim();
  }

  /** Persist a draft on effective focus exit or clear when empty.
   * Updates committed preview state only after durable write completion. */
  save(draft: AccountComposerDraft): Promise<boolean> {
    const scope = this.lifecycle?.capture();
    this.writeRevision++;
    const revision = this.writeRevision;
    this.workingPopulated = true;
    const keep = hasPersistableDraftContent(draft);
    if (keep) this.workingDrafts.set(draft.threadId, draft);
    else this.workingDrafts.delete(draft.threadId);
    const snapshot = new Map(this.workingDrafts);
    return this.enqueuePersist(draft.threadId, snapshot, revision, scope);
  }

  clear(threadId: number): Promise<boolean> {
    if (!this.workingDrafts.has(threadId) && !this.draftsState().has(threadId)) {
      return Promise.resolve(true);
    }
    const scope = this.lifecycle?.capture();
    this.writeRevision++;
    const revision = this.writeRevision;
    this.workingPopulated = true;
    this.workingDrafts.delete(threadId);
    const snapshot = new Map(this.workingDrafts);
    return this.enqueuePersist(threadId, snapshot, revision, scope);
  }

  /** Admission may finish after navigation saved the draft. Never remove a replacement snapshot. */
  clearIfCurrent(threadId: number, snapshot: AccountComposerDraft): boolean {
    if (this.get(threadId) !== snapshot) return false;
    void this.clear(threadId);
    return true;
  }

  /** Reload drafts from storage (used when a native Rust session commits directly to SQLite). */
  async refreshFromStorage(): Promise<void> {
    const scope = this.lifecycle?.capture();
    const revision = this.writeRevision;
    try {
      const value = (await this.webdb.readAccountState()).composerDrafts;
      if (
        (scope && this.lifecycle && !this.lifecycle.isCurrent(scope)) ||
        revision !== this.writeRevision ||
        !Array.isArray(value)
      ) {
        return;
      }
      const next = parseStoredDraftMap(value);
      this.workingPopulated = true;
      this.workingDrafts.clear();
      for (const [id, item] of next) this.workingDrafts.set(id, item);
      this.draftsState.set(next);
    } catch {
      // Storage may already be closed during logout transition.
    }
  }

  private async restore(): Promise<void> {
    const scope = this.lifecycle?.capture();
    const revision = this.writeRevision;
    try {
      const value = (await this.webdb.readAccountState()).composerDrafts;
      if (
        !this.hydrated ||
        (scope && this.lifecycle && !this.lifecycle.isCurrent(scope)) ||
        revision !== this.writeRevision ||
        !Array.isArray(value)
      ) {
        return;
      }
      const drafts = parseStoredDraftMap(value);
      this.workingPopulated = true;
      this.workingDrafts.clear();
      for (const [id, item] of drafts) this.workingDrafts.set(id, item);
      this.draftsState.set(drafts);
    } catch {
      // Storage closed before initial hydration settled.
    }
  }

  private enqueuePersist(
    threadId: number,
    snapshot: ReadonlyMap<number, AccountComposerDraft>,
    revision: number,
    scope: SessionWorkScope | undefined,
  ): Promise<boolean> {
    const values = Array.from(snapshot.values());
    const op = this.persistTail
      .catch(() => undefined)
      .then(async () => {
        if (scope && this.lifecycle && !this.lifecycle.isCurrent(scope)) {
          return false;
        }
        await this.webdb.writeComposerDrafts(values);
        if (scope && this.lifecycle && !this.lifecycle.isCurrent(scope)) {
          return false;
        }
        if (revision === this.writeRevision) {
          this.draftsState.set(new Map(snapshot));
        } else {
          const merged = new Map(this.draftsState());
          const entry = snapshot.get(threadId);
          if (entry) merged.set(threadId, entry);
          else merged.delete(threadId);
          this.draftsState.set(merged);
        }
        this.committed.next(threadId);
        return true;
      });
    this.persistTail = op.then(
      () => undefined,
      () => undefined,
    );
    return op.catch(() => false);
  }
}

export function hasPersistableDraftContent(
  draft: Pick<AccountComposerDraft, 'text' | 'quote'>,
): boolean {
  return (
    composerCanonicalToDisplayText(draft.text).trim().length > 0 ||
    (draft.quote !== undefined &&
      Number.isSafeInteger(draft.quote.seq) &&
      draft.quote.seq > 0)
  );
}

export function isAccountComposerDraft(
  value: unknown,
): value is AccountComposerDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (
    Object.keys(item).some(
      (key) => !['threadId', 'text', 'quote', 'updatedAt'].includes(key),
    )
  ) {
    return false;
  }
  if (
    typeof item['threadId'] !== 'number' ||
    !Number.isSafeInteger(item['threadId']) ||
    item['threadId'] <= 0 ||
    typeof item['text'] !== 'string' ||
    typeof item['updatedAt'] !== 'number' ||
    !Number.isFinite(item['updatedAt']) ||
    item['updatedAt'] < 0
  ) {
    return false;
  }
  const quote = item['quote'];
  if (quote !== undefined) {
    if (
      !quote ||
      typeof quote !== 'object' ||
      Array.isArray(quote) ||
      Object.keys(quote).some((key) => key !== 'seq') ||
      !Number.isSafeInteger((quote as { seq?: unknown }).seq) ||
      ((quote as { seq: number }).seq <= 0)
    ) {
      return false;
    }
  }
  return true;
}

function parseStoredDraftMap(
  value: readonly unknown[],
): Map<number, AccountComposerDraft> {
  const drafts = new Map<number, AccountComposerDraft>();
  for (const item of value) {
    if (!isAccountComposerDraft(item) || !hasPersistableDraftContent(item)) {
      continue;
    }
    drafts.set(item.threadId, item);
  }
  return drafts;
}
