import { SOMS_NOTIF_MSG } from './sw-notif-protocol';
import { getPushWorkerRegistration } from './push-worker-registration';

/** The push worker owns rendering and thread removal decisions. The page reports facts. */
const SOMS_TAG_PREFIX = 'soms-';

export async function clearBrowserMessageNotifications(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  const reg = await getPushWorkerRegistration();
  reg?.active?.postMessage({ type: SOMS_NOTIF_MSG.RESET });
  for (const notification of (await reg?.getNotifications()) ?? []) {
    if (notification.tag.startsWith(SOMS_TAG_PREFIX)) notification.close();
  }
}
