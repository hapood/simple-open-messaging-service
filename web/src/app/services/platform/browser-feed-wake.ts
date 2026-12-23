import { inject } from '@angular/core';
import { BrowserFeedCompletions } from '../browser-feed-completions.service';
import { activePushWorker } from '../push-worker-registration';
import { SessionLifecycleService } from '../session-lifecycle.service';
import { parseNotificationCommand, SOMS_NOTIF_MSG } from '../sw-notif-protocol';
import { synchronizeFeeds } from '../synchronize-feeds';

/** Resolve per wake: a push worker can activate after login or permission grant. */
export function createBrowserFeedWake() {
  const sessions = inject(SessionLifecycleService);
  const completions = inject(BrowserFeedCompletions);
  return async (event: string, value: unknown): Promise<void> => {
    if (!['HELLO', 'THREAD_FEED_UPDATED', 'STATE_FEED_UPDATED'].includes(event)) return;
    const scope = sessions.capture();
    if (!scope.sessionId || !sessions.isCurrent(scope)) return;
    const data = value as Record<string, unknown> | undefined;
    const command = parseNotificationCommand({
      type: SOMS_NOTIF_MSG.SYNC,
      loginSessionId: scope.sessionId,
      targets: event === 'HELLO'
        ? [{ stream: 'thread', feedId: data?.['threadFeedEndId'] },
           { stream: 'state', feedId: data?.['stateFeedEndId'] }]
        : event === 'THREAD_FEED_UPDATED'
          ? [{ stream: 'thread', feedId: data?.['threadFeedEndId'] }]
          : [{ stream: 'state', feedId: data?.['feedId'] }],
    });
    if (command?.type !== SOMS_NOTIF_MSG.SYNC) return;
    const worker = await activePushWorker();
    if (!sessions.isCurrent(scope)) return;
    if (worker) {
      worker.postMessage(command);
      return;
    }
    await synchronizeFeeds(command.targets, scope.sessionId, message => {
      if (sessions.isCurrent(scope)) completions.publish(message);
    });
  };
}
