import { InjectionToken, inject } from '@angular/core';
import { isTauri } from '../runtime';
import type { ConversationCommands } from './commands';
import { NativeConversationCommands } from './native-conversation-commands';
import { WebConversationCommands } from './web-conversation-commands';

export const CONVERSATION_COMMANDS = new InjectionToken<ConversationCommands>(
  'ConversationCommands',
  {
    providedIn: 'root',
    factory: () => isTauri()
      ? inject(NativeConversationCommands)
      : inject(WebConversationCommands),
  },
);
