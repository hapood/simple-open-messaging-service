/** Completion belongs to one operation, not the host's activation lifetime. */
export type ScrollCompletion = 'completed' | 'cancelled';
export type WindowCompletion =
  | { readonly status: 'completed' }
  | { readonly status: 'cancelled' }
  | { readonly status: 'failed'; readonly error: unknown };

export type ScrollCompletionCallback = (result: ScrollCompletion) => void;
export type WindowCompletionCallback = (result: WindowCompletion) => void;

// TODO: Wire required per-operation callbacks to scroll and Chatbox loadWindow calls.
// Source loadWindow returns query data only; it cannot report rendered positioning.
// Initialization uses the callback on its initial loadWindow, not on Chatbox binding.
// Later window reloads own independent callbacks on the existing source/scroller.
// Settle once per operation; clear operation ownership before invoking callbacks so
// reentrant navigation cannot complete/cancel a successor. Replacement, user interruption
// and binding abort cancel pending operations. Geometry compensation does not cancel,
// retarget or spend animation distance. Recovery stopping is not target arrival.
// Initialization succeeds only after window application, Angular render acknowledgement
// and initial positioning, not on query response or activation. Failures/cancellation
// settle explicitly. applyChanges itself has no independent completion callback.
// Validate binding/navigation identity before publishing success. Callers may submit a
// separate highlight change on success; the player never owns highlight or activation.
