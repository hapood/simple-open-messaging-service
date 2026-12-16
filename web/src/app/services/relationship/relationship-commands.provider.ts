import { InjectionToken, inject } from '@angular/core';
import { isTauri } from '../runtime';
import type { RelationshipCommands } from './commands';
import { NativeRelationshipCommands } from './native-relationship-commands';
import { WebRelationshipCommands } from './web-relationship-commands';

export const RELATIONSHIP_COMMANDS = new InjectionToken<RelationshipCommands>(
  'RelationshipCommands',
  {
    providedIn: 'root',
    factory: () => isTauri()
      ? inject(NativeRelationshipCommands)
      : inject(WebRelationshipCommands),
  },
);
