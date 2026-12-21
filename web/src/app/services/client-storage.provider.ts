import { ClientStorage } from './client-storage';
import { createPlatformStorage } from './platform/platform-providers';

/** Bind the domain port through the unified platform assembly. */
export function provideClientStorage() {
  return { provide: ClientStorage, useFactory: createPlatformStorage };
}
