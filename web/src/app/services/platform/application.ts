/** Cross-platform application commands. Platform assembly supplies every method;
 * unsupported commands reject, and supported but unwired commands fail explicitly.
 * Invocation policy (for example root Back) remains separate from implementation.
 * Native orchestration belongs to Rust; OS adapters only execute its commands. */
export interface ApplicationHost {
  /** Android backgrounds the task; native desktop minimizes the window.
   * Unsupported platforms reject; root-Back policy may omit the call. */
  background(): Promise<void>;
}
