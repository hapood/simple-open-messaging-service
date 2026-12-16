/** Signed integer CSS-pixel delta; producers reveal overlays before submission. */
export interface PaddingChange {
  readonly side: 'top' | 'bottom';
  readonly deltaPx: number;
}

// TODO: Keep an independent ordered pending list, outside ChatboxChange/Entry maps.
// Tab, search and composer producers report their own height differences, without
// source identities in Chatbox. Initial attachment reports current occupancy once;
// repeated activation must not double-add it. Validate binding lifetime on delivery.
// Preserve existing external keyboard/resize event hookups. Convert keyboard height
// changes directly to signed bottom-padding deltas; do not detect viewport shrinkage
// or add platform-dependent compensation branches. No new keyboard listener/scheduler.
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
// Both the scroll-specific check and ordinary check drain pending padding, even
// when no corresponding spinner or ordinary Entry change is eligible. Scroll may
// consume padding before the scheduled 100ms check; that check must not replay it.
// Capture a prefix, apply its deltas and positioning compensation once, then clear
// only that prefix. Additions during application remain queued; never clear the
// entire queue or overwrite a delta with the latest value. Draining padding must
// not clear pending trim/Entry work or cancel their independent scheduling handles.
// All check paths use this one padding consumer, never separate compensation logic.
// Padding-only work updates the divs and DOM-anchor compensation without Entry
// transform, regrouping, trimming or message rendering. It does not spend remaining
// scroll animation distance or change velocity. Preserve pending work during loading.
// Outer content adds only avoidance padding divs around inner content. Inner content
// contains all Entries, including spinner/3dot, each with a positioning UUID. Trim
// measures this inner extent directly; do not subtract padding from outer height or
// maintain a parallel height model. Only outer padding divs have no Entry UUID.
// Reject non-integer/non-finite deltas and invalid negative resulting heights rather
// than silently clamping, which would hide duplicate or unbalanced producer events.
