import type { ActivityFacts, ActivityState } from './activity-entry';
import type {
  EntryChange,
  QuotePreviewChange,
} from '../../lib/chat-box/chatbox-entry.contract';
import type { SpinnerChange, SpinnerSlot } from './chatbox-auxiliary.contract';
import type {
  ChatboxChange,
  LatestMessageNotification,
} from './chatbox-change.contract';

export type ChangeCategory =
  | 'ordinary'
  | 'activity'
  | 'padding'
  | 'highlight'
  | SpinnerSlot;
export type CapturedChanges = ReturnType<ChatboxPendingChanges['capture']>;

/** Next records only. Applied presentation and traversal belong to Chatbox. */
export class ChatboxPendingChanges {
  readonly entries = new Map<string, EntryChange>();
  readonly quotePreviews = new Map<string, QuotePreviewChange>();
  readonly auxiliary = new Map<
    SpinnerSlot | 'activity',
    SpinnerChange | ActivityFacts
  >();
  readonly latest: LatestMessageNotification[] = [];
  readonly highlights: Extract<ChatboxChange, { kind: 'highlight' }>[] = [];
  unread?: Extract<ChatboxChange, { kind: 'unread' }>;
  avatar?: Extract<ChatboxChange, { kind: 'avatar-preference' }>;

  targetComposerHeight?: Extract<ChatboxChange, { kind: 'composer-height' }>;

  enqueue(change: ChatboxChange): void {
    switch (change.kind) {
      case 'composer-height':
        if (!Number.isSafeInteger(change.heightPx) || change.heightPx < 0)
          throw new Error('Invalid composer height');
        this.targetComposerHeight = change;
        break;
      case 'quote-preview':
        this.quotePreviews.set(change.renderId, change);
        break;
      case 'entry':
        this.entries.set(change.change.renderId, change.change);
        break;
      case 'spinner':
        this.auxiliary.set(change.change.request.slot, change.change);
        break;
      case 'activity-result':
      case 'activity': {
        const previous = this.auxiliary.get('activity');
        this.auxiliary.set('activity', {
          kind: 'activity-facts',
          facts: [
            ...(previous?.kind === 'activity-facts' ? previous.facts : []),
            ...(change.kind === 'activity' ? [change.change] : []),
          ],
          results: [
            ...(previous?.kind === 'activity-facts' ? previous.results : []),
            ...(change.kind === 'activity-result' ? [change.change] : []),
          ],
        });
        break;
      }
      case 'unread':
        this.unread = change;
        break;
      case 'avatar-preference':
        this.avatar = change;
        break;
      case 'latest-seq':
        this.latest.push(change.notification);
        break;
      case 'highlight':
        this.highlights.push(change);
        break;
    }
  }

  /** Restore older applied facts ahead of notifications queued during rendering.
   * A retired request cannot deliver results to the next Activity instance. */
  deferActivity(previous?: ActivityState): void {
    if (previous) this.latest.unshift(...previous.pending);
    const queued = this.auxiliary.get('activity');
    const facts = queued?.kind === 'activity-facts' ? queued.facts : [];
    if (!previous && !facts.length) {
      this.auxiliary.delete('activity');
      return;
    }
    this.auxiliary.set('activity', {
      kind: 'activity-facts',
      facts: previous ? [
        ...previous.sending.values(),
        { kind: 'self-presentation', presentation: previous.self },
        ...facts,
      ] : facts,
      results: [],
    });
  }

  /** Capture only this transform's structural admission group, before traversal.
   * Unmounting and UUID matching never acknowledge records. */
  capture(plan: ReadonlySet<ChangeCategory>) {
    const targetComposerHeight = plan.has('padding') ? this.targetComposerHeight : undefined;
    const ordinary = plan.has('ordinary');
    const admitActivity = plan.has('activity');
    const slot = plan.has('top-spinner')
      ? 'top-spinner'
      : plan.has('bottom-spinner')
        ? 'bottom-spinner'
        : undefined;
    const unread = ordinary ? this.unread : undefined;
    const avatar = ordinary ? this.avatar : undefined;
    const highlights = plan.has('highlight') ? this.highlights.slice() : [];
    const entries = ordinary
      ? new Map(this.entries)
      : new Map<string, EntryChange>();
    const quotePreviews = ordinary
      ? new Map(this.quotePreviews)
      : new Map<string, QuotePreviewChange>();
    const auxiliary = new Map<
      SpinnerSlot | 'activity',
      SpinnerChange | ActivityFacts
    >();
    const activity = admitActivity ? this.auxiliary.get('activity') : undefined;
    if (activity) auxiliary.set('activity', activity);
    const latest = admitActivity ? this.latest.slice() : [];
    const spinner = slot ? this.auxiliary.get(slot) : undefined;
    if (slot && spinner?.kind === 'spinner-result')
      auxiliary.set(slot, spinner);
    return {
      entries,
      quotePreviews,
      activity,
      spinner: spinner?.kind === 'spinner-result' ? spinner : undefined,
      latest,
      unread,
      avatar,
      highlights,
      padding: plan.has('padding'),
      targetComposerHeight,
      structural: !!(
        entries.size ||
        quotePreviews.size ||
        activity ||
        spinner ||
        latest.length ||
        unread ||
        avatar
      ),
      // One completion point for all structural maps selected in this round.
      // Call only after successful rendering/positioning, including unmatched UUIDs.
      consume: (deferActivity = false) => {
        if (this.targetComposerHeight === targetComposerHeight) this.targetComposerHeight = undefined;
        if (this.unread === unread) this.unread = undefined;
        if (this.avatar === avatar) this.avatar = undefined;
        this.highlights.splice(0, highlights.length);
        consumeRecords(this.entries, entries);
        consumeRecords(this.quotePreviews, quotePreviews);
        if (deferActivity) {
          auxiliary.delete('activity');
          consumeRecords(this.auxiliary, auxiliary);
          return;
        }
        const newer = this.auxiliary.get('activity');
        if (
          activity?.kind === 'activity-facts' &&
          newer?.kind === 'activity-facts' &&
          newer !== activity
        ) {
          this.auxiliary.set('activity', {
            kind: 'activity-facts',
            facts: newer.facts.slice(activity.facts.length),
            results: newer.results.slice(activity.results.length),
          });
        }
        consumeRecords(this.auxiliary, auxiliary);
        this.latest.splice(0, latest.length);
      },
    };
  }

  get hasPending(): boolean {
    return !!this.targetComposerHeight || this.ordinaryPending || this.auxiliary.size > 0;
  }

  get ordinaryPending(): boolean {
    return !!(
      this.entries.size ||
      this.quotePreviews.size ||
      this.unread ||
      this.avatar ||
      this.latest.length ||
      this.highlights.length ||
      this.auxiliary.has('activity')
    );
  }
}

/** Delete captured identities only; synchronous rendering can run producers. */
export function consumeRecords<K, V>(
  pending: Map<K, V>,
  captured: ReadonlyMap<K, V>,
): void {
  for (const [key, value] of captured) {
    if (pending.get(key) === value) pending.delete(key);
  }
}
