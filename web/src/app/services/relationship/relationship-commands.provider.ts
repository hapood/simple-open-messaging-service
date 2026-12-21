import { InjectionToken, inject } from '@angular/core';
import { PLATFORM_PROVIDERS } from '../platform/platform-providers';
import type { RelationshipCommands } from './commands';

export const RELATIONSHIP_COMMANDS = new InjectionToken<RelationshipCommands>(
  'RelationshipCommands',
  {
    providedIn: 'root',
    factory: () => inject(PLATFORM_PROVIDERS).relationshipCommands(),
  },
);
