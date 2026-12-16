import { inject, Injectable, InjectionToken } from '@angular/core';
import { isTauri } from '../runtime';

export class UnsupportedCapabilityError extends Error {
  constructor(readonly capability: string) {
    super(`Unsupported platform capability: ${capability}`);
    this.name = 'UnsupportedCapabilityError';
  }
}

/** Cross-platform capability principles:
 * - Every platform implements the same required interface; no optional methods
 *   or optional chaining may turn a missing implementation into silent success.
 * - Supported capabilities perform the platform-specific operation.
 * - Unsupported capabilities reject with UnsupportedCapabilityError; they must
 *   not pretend to succeed through a no-op implementation.
 * - Supported but unwired capabilities fail explicitly as unimplemented, not
 *   unsupported. A TODO is not a working platform implementation.
 * - Invocation policy is separate from capability implementation: desktop root
 *   Back does not call background(), while explicit desktop minimization does.
 * - Select implementations at platform assembly, not in each business caller.
 *   Native policy/orchestration belongs to Rust; OS adapters execute commands.
 */
export interface ApplicationHost {
  /** Android backgrounds the task; native desktop minimizes the window.
   * Unsupported platforms reject explicitly; root-Back policy may omit the call. */
  background(): Promise<void>;
}

@Injectable({ providedIn: 'root' })
class WebApplicationHost implements ApplicationHost {
  async background(): Promise<void> {
    throw new UnsupportedCapabilityError('application.background');
  }
}

@Injectable({ providedIn: 'root' })
class NativeApplicationHost implements ApplicationHost {
  async background(): Promise<void> {
    // TODO: Connect typed Rust application-background RPC. Rust selects the host
    // command; Android/Kotlin only executes task backgrounding and desktop adapters
    // minimize the window. Never substitute Activity finish or process termination.
    throw new Error('TODO: connect Rust application background capability');
  }
}

export const APPLICATION_HOST = new InjectionToken<ApplicationHost>('ApplicationHost', {
  providedIn: 'root',
  factory: () => isTauri() ? inject(NativeApplicationHost) : inject(WebApplicationHost),
});
