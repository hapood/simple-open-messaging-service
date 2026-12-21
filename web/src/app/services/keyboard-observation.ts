/** All lengths are CSS px. Timestamps are monotonic milliseconds within the source's
 * clock, not wall time. Native CSS conversion assumes the configured unzoomed WebView. */
export interface KeyboardObservation {
  source: 'android-insets' | 'android-visible-frame';
  bottomOcclusion: number;
  /** Known destination while animating; exactly bottomOcclusion for direct settled updates. */
  targetBottomOcclusion: number;
  /** Finite difference of observed coverage, CSS px/ms; null without a timed pair. */
  estimatedVelocity: number | null;
  timestamp: number;
  phase: 'animating' | 'settled';
  duration: number | null;
  animationId: number | null;
  /** Host measurement frame, not a claim about the page's asynchronously updated layout. */
  viewport: { height: number; offsetTop: number; layoutHeight: number };
  /** Android Type.ime bottom in window coordinates; null when the source cannot measure it. */
  rawWindowIme: number | null;
}

export type NativeKeyboardObservation = Omit<
  KeyboardObservation,
  'estimatedVelocity'
>;

/** Validate the native boundary; absent fields are not equivalent to explicitly unknown facts. */
export function isNativeKeyboardObservation(value: unknown): value is NativeKeyboardObservation {
  if (typeof value !== 'object' || value === null) return false;
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const nonnegative = (v: unknown): v is number => finite(v) && v >= 0;
  const nullable = (v: unknown): boolean => v === null || nonnegative(v);
  const v = value as Record<string, unknown>;
  const viewport = v['viewport'];
  if (typeof viewport !== 'object' || viewport === null) return false;
  const frame = viewport as Record<string, unknown>;
  return (
    (v['source'] === 'android-insets' || v['source'] === 'android-visible-frame') &&
    nonnegative(v['bottomOcclusion']) &&
    nonnegative(v['targetBottomOcclusion']) &&
    nonnegative(v['timestamp']) &&
    (v['phase'] === 'animating' || v['phase'] === 'settled') &&
    (v['phase'] !== 'settled' || v['targetBottomOcclusion'] === v['bottomOcclusion']) &&
    nullable(v['duration']) &&
    (v['animationId'] === null || (nonnegative(v['animationId']) && Number.isSafeInteger(v['animationId']))) &&
    nullable(v['rawWindowIme']) &&
    nonnegative(frame['height']) && finite(frame['offsetTop']) && nonnegative(frame['layoutHeight'])
  );
}
