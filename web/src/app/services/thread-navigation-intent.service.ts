import type { SessionWorkScope } from './session-lifecycle.service';
import type {
  NotificationReply,
  ThreadNavigationIntent,
} from './thread-navigation-intent';

/** Notification delivery hands navigation to the application, not to a concrete UI. */
export abstract class ThreadNavigationIntentService {
  abstract offer(
    intent: ThreadNavigationIntent,
    reply: NotificationReply,
    scope?: SessionWorkScope,
  ): void;
}
