//! Target native HTTP ownership boundary. This module is an architecture scaffold,
//! not an alternative transport implementation.
//!
//! Pool: reusable reqwest clients and bounded admission; no active-login lookup or
//! login cancellation binding. Long-lived SSE must not consume short-request slots.
//!
//! Request: one owned invocation reference with an awaitable result and cancellation
//! capability. Cancellation drops queued admission or the active HTTP/body future and
//! releases its permit. It never promises to undo a server-side mutation.
//!
//! Scope: capture the login/work cancellation token, route and authority at admission,
//! or explicitly admit an independent authentication/server request. Never resolve a
//! replacement login after await. Work cancellation cancels its requests, not the pool.
//!
//! Latest-query replacement is a Web business capability, not a native round scheduler.
//! HELLO/feed/database schedulers serialize rounds: a subsequent round waits for the
//! preceding round to finish. New triggers do not cancel the executing round.
//!
//! RPC: the invocation reference owns cancellation across the JS/Rust boundary.
//! TODO: Implement RPC reference cancellation before removing proxy's prepared-token
//! and cancel_http_request protocol; a JS-only rejected Promise is not cancellation.
//!
//! TODO: Route login_request and scheduled proxy HTTP through these layers, preserving
//! captured credentials, replay-safety, origin selection and body inactivity limits.
//! TODO: Integrate scoped HTTP with existing HELLO/feed/database round ownership.
//! Keep trigger coalescing and pending facts in each scheduler, with commit-time
//! work/session validation. Network cancellation never authorizes a late database commit.
//! TODO: Audit cancellation after transaction admission separately from network abort.
//! Do not cancel shared synchronization because one UI consumer stops waiting.
