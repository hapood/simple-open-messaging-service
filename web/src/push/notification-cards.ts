import type { NotificationDescriptor } from '../app/services/notification-descriptor.model';
import { parseNotificationIntent } from '../../../shared/notification-opening';
import { notificationTargetKey, type NotificationTarget } from '../../../shared/notification-target';

const CARD_PREFIX = 'soms-card-';
const CARD_LIMIT = 20;

function postedAt(card: Notification): number {
  const timestamp = (card as Notification & { timestamp?: number }).timestamp;
  return typeof timestamp === 'number' ? timestamp : 0;
}

/** Query the actual OS notification set for every update; no mirrored card state.
 * Callers serialize presentation with the notification projection lock. */
export class BrowserNotificationCards {
  private lastAcceptedAlert: number | undefined;

  reset(): void {
    this.lastAcceptedAlert = undefined;
  }

  constructor(
    private readonly registration: Pick<ServiceWorkerRegistration, 'getNotifications' | 'showNotification'>,
    private readonly alertPolicy: () => Promise<string | undefined> = async () => undefined,
    private readonly now: () => number = Date.now,
  ) {}

  async clearOtherSessions(loginSessionId: string): Promise<void> {
    for (const card of await this.registration.getNotifications()) {
      if (card.tag.startsWith(CARD_PREFIX) && card.data?.loginSessionId !== loginSessionId)
        card.close();
    }
  }

  private async cards(key: string, loginSessionId: string): Promise<Notification[]> {
    return (await this.registration.getNotifications()).filter(card => {
      if (!card.tag.startsWith(CARD_PREFIX)) return false;
      // Decode the OS-owned serialized payload once, before using the internal contract.
      const intent = parseNotificationIntent(card.data);
      return intent !== null && intent.loginSessionId === loginSessionId &&
        notificationTargetKey(intent.target) === key;
    });
  }

  /** Keep at most 20 cards for this login when this batch adds a card. */
  async limit(
    loginSessionId: string,
    descriptors: NotificationDescriptor[],
  ): Promise<NotificationDescriptor[]> {
    const shows = descriptors.filter(descriptor => descriptor.count > 0);
    const owned = (await this.registration.getNotifications()).filter(card =>
      card.tag.startsWith(CARD_PREFIX) && card.data?.loginSessionId === loginSessionId);
    const keyOf = (card: Notification) => {
      const intent = parseNotificationIntent(card.data);
      return intent?.loginSessionId === loginSessionId
        ? notificationTargetKey(intent.target) : undefined;
    };
    const showKeys = new Set(shows.map(descriptor => notificationTargetKey(descriptor.data.target)));
    const present = new Set(owned.map(keyOf).filter((key): key is string => key !== undefined));
    if (![...showKeys].some(key => !present.has(key))) return descriptors;
    const removeKeys = new Set(descriptors.filter(descriptor => descriptor.count === 0)
      .map(descriptor => notificationTargetKey(descriptor.data.target)));
    const untouched = owned.filter(card => {
      const key = keyOf(card);
      return key !== undefined && !showKeys.has(key) && !removeKeys.has(key);
    }).sort((left, right) => postedAt(left) - postedAt(right));
    let projected = showKeys.size + untouched.length;
    for (const card of untouched) {
      if (projected <= CARD_LIMIT) break;
      card.close();
      projected -= 1;
    }
    const drop = new Set<string>();
    if (projected > CARD_LIMIT) {
      const updates = owned.filter(card => {
        const key = keyOf(card);
        return key !== undefined && showKeys.has(key);
      }).sort((left, right) => postedAt(left) - postedAt(right));
      const dropped = new Set<string>();
      for (const card of updates) {
        if (projected <= CARD_LIMIT) break;
        const key = keyOf(card);
        if (!key || dropped.has(key)) continue;
        card.close();
        dropped.add(key);
        projected -= 1;
      }
      for (const key of dropped) drop.add(key);
    }
    for (const descriptor of shows) {
      if (projected <= CARD_LIMIT) break;
      const key = notificationTargetKey(descriptor.data.target);
      if (present.has(key) || drop.has(key)) continue;
      drop.add(key);
      projected -= 1;
    }
    return descriptors.filter(descriptor =>
      !drop.has(notificationTargetKey(descriptor.data.target)));
  }

  async remove(target: NotificationTarget, loginSessionId: string): Promise<void> {
    const key = notificationTargetKey(target);
    for (const card of await this.cards(key, loginSessionId)) card.close();
  }

  async show(
    descriptor: NotificationDescriptor,
    sessionId: number,
    loginSessionId: string,
  ): Promise<string | undefined> {
    const key = notificationTargetKey(descriptor.data.target);
    const policy = (await this.alertPolicy()) ?? 'cooldown_5s';
    const previous = await this.cards(key, loginSessionId);
    const current = previous[0];
    const id = current?.tag ?? CARD_PREFIX + crypto.randomUUID();
    if (!['cooldown_2s', 'cooldown_5s', 'once_per_thread'].includes(policy))
      throw new Error('Invalid notification alert policy');
    const eligible = policy === 'once_per_thread'
      ? current === undefined
      : this.lastAcceptedAlert === undefined || this.now() - this.lastAcceptedAlert >=
        (policy === 'cooldown_2s' ? 2000 : 5000);
    const alert = !descriptor.silent && eligible;
    await this.registration.showNotification(descriptor.title, {
      body: descriptor.body,
      tag: id,
      data: {
        ...descriptor.data,
        sessionId,
        loginSessionId,
        notificationId: id,
      },
      icon: descriptor.icon ?? undefined,
      lang: descriptor.lang,
      timestamp: this.now(),
      silent: !alert,
      renotify: alert,
    } as NotificationOptions & { renotify: boolean });
    if (alert) this.lastAcceptedAlert = this.now();
    for (const card of previous) if (card.tag !== id) card.close();
    return id;
  }
}
