import type { Observable } from 'rxjs';
import type { MessageInput } from '../../components/message-cards/message-input';
/** Raw queried window, not an Entry build/render contract.
 * Source determines the split; newer includes the positioning target.
 * Empty halves do not prove history ends: directional evidence is explicit. */
export type LocalGap = { readonly kind: 'localGap'; readonly left: number; readonly right: number };
export type WindowItem = MessageInput | LocalGap;
export interface SourceWindowResult {
  readonly older: readonly WindowItem[];
  readonly newer: readonly WindowItem[];
  readonly cacheEnd?: number;
  readonly hasOld: boolean;
  readonly hasNew: boolean;
}

export type CbSourceWindowRequest =
  | { kind: 'latest'; count: number }
  | { kind: 'start'; count: number }
  | {
      kind: 'around';
      messageId: number;
      olderCount: number;
      newerCount: number;
    };

/** Components convert transport results into complete replace/remove Changes.
 * items + hasMore is sufficient: hasMore supplies directional terminal evidence,
 * including empty pages. Do not add a second take/through coverage result contract.
 * A bounded gap request preserves the original gap kind for its unscanned
 * remainder. Only server evidence can establish a server gap. Spinner
 * continuation is different: fixed-direction requests expand continuously from
 * the mounted edge, so they do not introduce a joining gap. hasMore creates the
 * next same-direction edge spinner, not a gap for remaining history. Any explicit
 * server gap in raw items is separate from this continuation rule. Transform merges touching
 * same-state gaps; mounted gaps own interval requests and payload replacement.
 * Request-time neighbour boundaries belong to component changes, not page metadata. */
export type MessagePageResult =
  | {
      readonly kind: 'items';
      readonly items: readonly MessageInput[];
      /** Source-owned directional evidence; never inferred from an empty page. */
      readonly hasMore: boolean;
    }
  | { readonly kind: 'error'; readonly error: unknown };

/** A bounded request in local left-open/right-closed coordinates. */
export interface GapPageRequest {
  readonly left: number;
  readonly right: number;
  readonly direction: 'newer' | 'older';
  readonly count: number;
}

/** Coverage is independent of visible rows, including empty/deleted coordinates.
 * newer covers (left, scannedThrough]; older covers (scannedThrough, right].
 * hasMore=false accounts for the entire requested interval. */
export interface GapPageResult {
  readonly items: readonly MessageInput[];
  readonly scannedThrough: number;
  readonly hasMore: boolean;
}

/** Mounted gaps own sequential demand; sources execute one bounded page only. */
export abstract class GapSource {
  abstract requestGapPage(request: GapPageRequest, signal: AbortSignal): Promise<GapPageResult>;
}

/**
 * Data APIs used by the host and spinner components, never by the kernel.
 * The host provides its one-shot binding instance using this class as the DI key.
 * Binding replacement replaces all child components and aborts the old source.
 * No root provider: binding abort owns cancellation. Latest seq/author notifications
 * belong to Chatbox, subscribed before source initialization. Source returns raw
 * queried bodies/gaps; it is not a live-push cache or notification relay.
 */
export abstract class CbSource {
  /** Source returns the actual split; newer includes the positioning target.
   * Chatbox supplies the target on every call, including initial/empty windows.
   * Source does not retain a read-position fallback or infer a target from emptiness. */
  abstract loadWindow(
    request: CbSourceWindowRequest,
    signal: AbortSignal,
  ): Promise<SourceWindowResult>;
  /** Older-side end <= 0 returns an empty page with hasMore=false without I/O.
   * This is explicit hasOld=false boundary evidence, not an empty-page inference. */
  abstract requestOlder(cursorSeq: number, count: number): Observable<MessagePageResult>;
  abstract requestNewer(cursorSeq: number, count: number): Observable<MessagePageResult>;
  abstract destroy(): void;
}
