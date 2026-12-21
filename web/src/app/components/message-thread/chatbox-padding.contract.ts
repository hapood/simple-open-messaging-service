/** Signed integer CSS-pixel delta; producers reveal overlays before submission. */
export interface PaddingChange {
  readonly side: 'top' | 'bottom';
  readonly deltaPx: number;
}

// TODO: Keep an independent ordered pending list, outside ChatboxChange/Entry maps.
// Tab, search and composer producers report their own height differences, without
// source identities in Chatbox. Initial attachment reports current occupancy once;
// repeated activation must not double-add it. Validate binding lifetime on delivery.
// Preserve existing external keyboard/resize event hookups. ChatboxKeyboardPadding
// admits keyboard direction/final-position changes internally: a known target is usable
// from animation start; unknown targets wait for a reliable ended observation. Submit
// bottom differences from the last requested endpoint, never sum progress-frame heights.
// Same-direction target changes must submit too. Do not infer targets from viewport
// shrinkage, cancellation or elapsed time. No new platform listener/scheduler.
// Keyboard changes use the same list and positioning transaction as other padding.
// All producers for a side contribute to ONE corresponding padding div height.
// Current is the applied top/bottom padding. Next is the ordered unconsumed delta
// list. Synchronous accumulation validates current plus next, but must not advance
// current before DOM application. On successful consumption advance current by the
// captured deltas and remove that next prefix; retain later arrivals. No next means
// unchanged, not zero padding. Do not replace additive events with latest values.
// requestPadding synchronously accumulates and validates deltas against pending
// heights, then internally coalesces its own 100ms padding check. Its timer/microtask
// handles are independent of change and trim checks. No immediate DOM write or
// separate caller-side throttle; padding never marks trim. Admit during motion.
// Checks enter transform at most once after common admission. Transform selects
// padding during motion even when no spinner or ordinary Entry change is eligible.
// Scroll may consume padding before its scheduled check, which must not replay it.
// Padding and Entries share one render/position transaction, never two compensations.
// Capture a prefix, apply its deltas and positioning compensation once, then clear
// only that prefix. Additions during application remain queued; never clear the
// entire queue or overwrite a delta with the latest value. Draining padding must
// not clear pending trim/Entry work or cancel their independent scheduling handles.
// Admit consumption only while active (visible). Inactive producers still append
// validated deltas; blocked checks retain the whole pending prefix. Activation retries
// through the padding-owned schedule without resetting current heights or reporting
// initial occupancy again. Dialog avoidance does not change check admission.
// All check paths use this one padding consumer, never separate compensation logic.
// A padding-only transform updates the divs and positioning without scanning or
// rebuilding Entries, regrouping, trimming or message rendering. It does not spend remaining
// scroll animation distance or change velocity. Preserve pending work during loading.
// Outer content adds only avoidance padding divs around inner content. Inner content
// contains all Entries, including spinner/3dot, each with a positioning UUID. Trim
// measures this inner extent directly; do not subtract padding from outer height or
// maintain a parallel height model. Only outer padding divs have no Entry UUID.
// Reject non-integer/non-finite deltas and invalid negative resulting heights rather
// than silently clamping, which would hide duplicate or unbalanced producer events.
