import type { ApplicationHost } from './application';
import { UnsupportedCapabilityError } from './unsupported-capability-error';

export const browserApplication: ApplicationHost = {
  async background(): Promise<void> {
    throw new UnsupportedCapabilityError('application.background');
  },
};

export const nativeApplication: ApplicationHost = {
  async background(): Promise<void> {
    // TODO: Connect typed Rust application-background RPC. Rust selects the host
    // command; Android/Kotlin only executes task backgrounding and desktop adapters
    // minimize the window. Never substitute Activity finish or process termination.
    throw new Error('TODO: connect Rust application background capability');
  },
};
