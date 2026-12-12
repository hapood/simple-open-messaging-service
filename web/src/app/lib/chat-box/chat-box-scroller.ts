import type { Signal } from '@angular/core';
import type { Message } from '../../services/model';
import type { SendActivityState } from './send-activity';
import type { MessageInput, ServerGap } from '../../components/message-cards/message-input';

export interface EntryView {
  readonly isShowHead: boolean;
  readonly isGroupStart: boolean;
  readonly groupPosition: 'single' | 'head' | 'body' | 'tail';
}

/** Fixed source page size. Requests belong to the host and Entry components. */
export const PAGE_SIZE = 20;

export interface MessageEntry {
  readonly kind: 'message';
  readonly renderId: string;
  readonly message: Message;
  readonly selections: ReadonlyMap<number, boolean>;
  readonly view: EntryView;
}

export interface AlbumEntry {
  readonly kind: 'album';
  readonly renderId: string;
  readonly messages: readonly [Message, ...Message[]];
  readonly selections: ReadonlyMap<number, boolean>;
  readonly view: EntryView;
}

export interface GapEntry {
  readonly kind: 'gap';
  readonly renderId: string;
  readonly data: ServerGap;
}

export interface DateEntry {
  readonly kind: 'date';
  readonly renderId: string;
  /** Raw timestamp used by the date component, not a preformatted label. */
  readonly timestamp: number;
}

export interface UnreadEntry {
  readonly kind: 'unread';
  readonly renderId: string;
}

export type ListEntry = MessageEntry | AlbumEntry | GapEntry | DateEntry | UnreadEntry;

// TODO: Emit dates/unread separators in the same forward neighbour traversal.
// Preserve renderId continuity across message/album replacement and splitting;
// separators participate in trimming and DOM anchors, not auxiliary loading slots.
// Components consume message/messages directly; do not restore items/data/seqs
// aliases or require separators and gaps to carry selection and message view data.

export function isGapItem(message: MessageInput): message is ServerGap {
  return 'kind' in message && message.kind === 'serverGap';
}

/** Complete latest payload, never a component reference, callback or incremental tomb patch. */
export type EntryChange =
  | {
      readonly kind: 'replace';
      readonly renderId: string;
      readonly items: readonly MessageInput[];
      /** Explicit terminal evidence, including an empty terminal delivery. */
      readonly boundary?: 'oldest' | 'newest' | 'both';
    }
  | { readonly kind: 'remove'; readonly renderId: string };

/** Plain source data, existing Entries and component changes share one transform input. */
export type TransformInput = ListEntry | MessageInput | EntryChange;

/** Previous geometry is a viewport position; the new anchor is a separate uuid. */
export interface AnchorPosition {
  readonly top: number;
  readonly bottom: number;
}

export interface TransformContext {
  /** Old Entry identifying the left/right split; null for an empty mounted list. */
  readonly splitRenderId: string | null;
  /** Scene's applied display position, supplied on every transform. */
  readonly unreadSeq: number | null;
  /** Host-owned map captured for this transaction; Entries retain this same map.
   * Selection changes update Entry presentation without remerging raw messages. */
  readonly selections: ReadonlyMap<number, boolean>;
  readonly hasOld: boolean;
  readonly hasNew: boolean;
}

export type TransformResult =
  | {
      readonly kind: 'empty';
      readonly entries: readonly [];
    }
  | {
      readonly kind: 'positioned';
      readonly entries: readonly [ListEntry, ...ListEntry[]];
      /** Must identify an Entry in this result, including after replacement/removal. */
      readonly anchorRenderId: string;
    };

/**
 * TODO: Implement the single forward Entry/message/Change walk.
 *
 * `older` contains already processed Entries; `pending` is consumed once, with one
 * Entry of lookahead. Use previous/current/next context to update the middle item;
 * either neighbour may be null. Retain the processed predecessor, not a second
 * traversal or a two-item-only updater. Expand only when
 * a Change or neighbour replacement requires it; do not pre-expand the list.
 *
 * Handle gap and media merging, capacity/unread boundaries, presentation flags,
 * date fallback and dividers in this same walk. Spinners/3dot use separate
 * Chatbox auxiliary data and rendering, never Entries. Determine uuid
 * continuity and the new anchor as replacements occur, not by a later scan.
 * Presentation changes alone do not restart content merging.
 */
export type CbTransform = (
  older: readonly ListEntry[],
  pending: Iterable<TransformInput>,
  context: TransformContext,
) => TransformResult;

/**
 * Source determines the split. `newer` includes the positioning target.
 * An empty half describes the split and does not prove a history end.
 * Source-owned history evidence is explicit, including for empty windows.
 */
export interface CbBuildInput {
  readonly older: readonly MessageInput[];
  readonly newer: readonly MessageInput[];
  readonly hasOld: boolean;
  readonly hasNew: boolean;
}

export interface CbConfig {
  maxAboveHeight?: number;
  maxBelowHeight?: number;
}

export interface CbOptions {
  /** One instance belongs to one thread and one binding; it is never rebound. */
  readonly threadId: number;
  /** Abort permanently stops this instance's animation, timers and observation. */
  readonly signal: AbortSignal;
  viewport: HTMLElement;
  content: HTMLElement;
  /** Host injects the ordinary-chat or reference-chain business transform. */
  transform: CbTransform;
  /** Workspace authority; no local active/idle state machine or active setter. */
  isActive: Signal<boolean>;
  config?: CbConfig;
}

/** A stack-local render transaction, not a second stored Entry list. */
/** TODO: When active and pinned to bottom, capture the last rendered element's
 * position as the pre-transform anchor, not a generic viewport-bottom coordinate.
 * Resolve its corresponding final anchor in the same transform. If no element is
 * mounted, use the separate empty-render/first-arrival rule.
 * Pinning is valid only while active: deactivate clears it synchronously; activate
 * measures whether the current viewport is at bottom rather than restoring a
 * cached pin. Background changes cannot implicitly re-enable bottom pinning. */
export interface RenderCommit {
  readonly position: AnchorPosition;
  readonly anchorRenderId: string | null;
  readonly followArrival: boolean;
}

export interface CbScrollInfo {
  scrollTop: number;
  scrollHeight: number;
  viewportHeight: number;
  oldestId: number | null;
  newestId: number | null;
  atTop: boolean;
  atBottom: boolean;
  noOlder: boolean;
  noNewer: boolean;
}

/**
 * TODO: Implement this contract, then migrate both production hosts together.
 *
 * The host owns the complete synchronous transaction:
 *   build/applyChanges -> detectChanges -> rendered(commit).
 * Each instance is initialized once with threadId and a binding AbortSignal.
 * No rebind/unbind lifecycle, source subscriptions, request promises,
 * afterRenderEffect commit, parallel raw item store, committed list or WorkingRow cache.
 *
 * Retained kernel state: published Entries and rendering/geometry capabilities.
 * Host render controller owns pending changes, dirty and the applied unreadSeq;
 * transform receives that seq through context on every run, without another
 * kernel copy or divider cache. Kernel also consumes the host-provided workspace
 * active signal; geometry and a single relative-displacement scroll player.
 * Player motion state is signed velocity plus signed remaining distance, never an
 * absolute target. An explicit target/recovery mode distinguishes navigation from
 * overscroll recovery. Before integrating a recovery frame, recheck overscroll;
 * if recovery is no longer needed, stop without moving or completing navigation.
 * Trim/anchor/composer compensation only changes DOM scroll and
 * overscroll, not player state; no target rebasing or animation restart.
 * Selection belongs to the
 * host; read reporting uses immediate DOM measurement, not retained read state.
 * Pending operations describe work, not additional scheduling dirty flags.
 */
export abstract class ChatBoxScroller {
  protected constructor(protected readonly options: CbOptions) {
    options.signal.throwIfAborted();
    // TODO: Register terminal abort cleanup after concrete resources are initialized.
    // Do not invoke an overridable cleanup method from this base constructor.
  }

  /** Shared dispatch for build and eligible changes; no source or scene branching here. */
  protected transform(
    older: readonly ListEntry[],
    pending: Iterable<TransformInput>,
    context: TransformContext,
  ): TransformResult {
    return this.options.transform(older, pending, context);
  }

  abstract readonly entries: Signal<readonly ListEntry[]>;
  /** Rendered after the mount list, including when viewing older history. Never an Entry. */
  abstract readonly sendActivity: Signal<SendActivityState>;

  // TODO: Publish host-admitted activity presentation in the shared render
  // transaction; do not keep another pending activity store here. Capture old
  // geometry before publication and compensate in rendered(commit), continuing
  // the same player. Pure presentation changes do not remerge Entries; catch-up
  // decisions consume notification facts at transform's final 3dot step.
  // Empty-list arrival uses viewport-bottom-edge rise, never a synthetic Entry.
  // Binding abort cancels pending UI work, not global outbox execution.
  // TODO: Expose an immediate DOM measurement of fully visible message seqs for
  // the host to submit once through the conversation provider. Do not cache read
  // progress here or introduce dwell timers, flush/reset or deferred reanchoring.

  /**
   * TODO: Seed newer[0], otherwise older's last item, with a uuid before transform.
   * No pre-render DOM measurement. Both halves empty use the empty result.
   * Initial history positioning is distinct from first-message arrival.
   * Invoke this.transform for the host-selected business conversion.
   */
  abstract build(input: CbBuildInput): RenderCommit;

  /** Internal application primitive for host-admitted payloads, not a producer
   * notification API. Pending change maps and check admission belong to the host. */
  abstract entryChange(change: EntryChange): void;

  // TODO: Host requestChange(change) owns pending groups, dirty and check().
  // Activation, mount completion and animation opportunities call host check
  // directly. No empty kernel requestChange or second notification scheduler.
  // Migrate application methods below to accept host-selected transaction work;
  // do not duplicate pending maps or dirty state inside the kernel.

  /**
   * Constant-time admission only: active, destroyed, dirty, synchronous reentry.
   * The host invokes this on notifications, activation, scroll and motion settle.
   */
  abstract canApplyChanges(): boolean;

  /**
   * TODO: Accept transaction work selected by host check; do not maintain another
   * pending queue or dirty flag here. Ordinary Entry work waits during motion.
   * Eligible directional spinner/3dot work trims only the opposite side before
   * applying changes, protecting visible content and the anchor. Composer geometry
   * can also change during motion without changing player velocity/remaining travel.
   * Invoke transform once when content or final 3dot/latest-notification decisions
   * require it; presentation-only updates must not remerge raw messages.
   * Host retains deferred work and clears only consumed versions after application.
   * The legacy no-argument signature below still needs the admitted-work contract.
   * Capture old geometry and follow intent locally; publish one render token.
   */
  abstract applyChanges(): RenderCommit | null;

  /**
   * TODO: Read extent and resolve only commit.anchorRenderId after synchronous DOM
   * render; missing DOM for a nonempty result is an error. Compensate to the saved
   * viewport position, then continue the single player and evaluate bottom state.
   * First-message arrival uses the viewport bottom edge as its old position.
   * RAF skips wholly invisible travel to the nearest touching viewport edge.
   */
  abstract rendered(commit: RenderCommit): void;

  /** TODO: Fold trim into the admitted transaction, never a separate list pass.
   * Directional edge changes trim the opposite side before mutation, including
   * eligible motion-time updates. Ordinary trim waits for its normal admission. */
  abstract requestTrim(): void;
  // TODO: Retain only this display's unread seq, changed by host-admitted unread
  // payloads. Pass it to every transform; derive divider placement there rather
  // than storing a divider-ready state or exposing another producer setter.
  abstract setFollowBottom(enabled: boolean): void;

  /** Mounted-only positioning resolves the Entry uuid and uses the single player.
   * TODO: True requires the actual latest-end message to be mounted, not merely a
   * final Entry, spinner or gap. Otherwise the scene uses its existing source's
   * latest-window query and builds/positions that result without replacing source.
   * Align this legacy signature with the scene's known latest boundary. */
  abstract goToLatest(): boolean;
  abstract smoothScrollToMessage(id: number, overscroll?: number, highlight?: boolean): boolean;
  abstract scrollToTop(): void;
  abstract getInfo(): CbScrollInfo;
  abstract isPinnedToBottom(): boolean;

  /** TODO: Update bounds only; no resize debounce, pin restoration or rendering. */
  abstract updateGeometry(): void;

  // TODO: Binding abort performs terminal cleanup: stop DOM observation, RAF,
  // arrival timers and pending changes. Retain published Entries for the host's
  // exit presentation; Angular owns eventual DOM removal. Do not expose a second
  // clear/destroy/unbind path or cancel the independently owned source here.
}
