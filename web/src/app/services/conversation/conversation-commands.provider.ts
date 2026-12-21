import { InjectionToken, inject } from '@angular/core';
import { PLATFORM_PROVIDERS } from '../platform/platform-providers';
import type { ConversationCommands } from './commands';

export const CONVERSATION_COMMANDS = new InjectionToken<ConversationCommands>(
  'ConversationCommands',
  {
    providedIn: 'root',
    factory: () => inject(PLATFORM_PROVIDERS).conversationCommands(),
  },
);
