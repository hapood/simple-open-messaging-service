/** A row's edges in content coordinates. */
export interface Span {
  readonly top: number;
  readonly bottom: number;
}

/**
 * Position captured before a list change. Edges are relative to the viewport;
 * renderId identifies the Entry chosen for positioning. Transform must resolve
 * its identity into the published list before the render is positioned.
 */
export interface LayoutAnchor {
  readonly renderId: string;
  readonly top: number;
  readonly bottom: number;
  /** The visual offset (scrollTop minus translateY) at capture. */
  readonly offset: number;
}
