import { describe, it, expect, vi } from 'vitest';
import { BrowserNotificationCards } from '../../push/notification-cards';
import type { NotificationDescriptor } from './notification-descriptor.model';

const login = '11111111-1111-4111-8111-111111111111';

const descriptor: NotificationDescriptor = {
  kind: 'thread-message',
  title: 'Peer',
  body: 'First',
  count: 1,
  lang: 'en',
  icon: null,
  silent: false,
  previewMode: 'message',
  data: { target: { kind: 'thread', threadId: 7 }, latestSeq: 1 },
};

function system() {
  const active = new Map<string, Notification>();
  const showNotification = vi.fn(
    async (_title: string, options?: NotificationOptions) => {
      const tag = options!.tag!;
      const card = {
        tag,
        data: options!.data,
        body: options!.body,
        close: () => {
          if (active.get(tag) === card) active.delete(tag);
        },
      } as Notification;
      active.set(tag, card);
    },
  );
  const registration = {
    getNotifications: vi.fn(async (filter?: GetNotificationOptions) =>
      [...active.values()].filter(
        (card) => !filter?.tag || card.tag === filter.tag,
      ),
    ),
    showNotification,
  };
  return { active, registration, showNotification };
}

describe('Browser notification instances', () => {
  it('separates request and message instances and removes only the addressed target', async () => {
    const os = system();
    const cards = new BrowserNotificationCards(os.registration);
    const request: NotificationDescriptor = {
      ...descriptor,
      data: { target: { kind: 'group-join-requests', threadId: 7 } },
    };
    const messageId = (await cards.show(descriptor, 11, login))!;
    const requestId = (await cards.show(request, 11, login))!;
    expect(requestId).not.toBe(messageId);

    await cards.remove({ kind: 'thread', threadId: 7 }, login);
    expect([...os.active.keys()]).toEqual([requestId]);

    // Silent updates replace the content of the same card instance.
    await cards.show(request, 11, login);
    expect(os.active.size).toBe(1);
    expect(os.showNotification.mock.lastCall?.[1]?.silent).toBe(true);
  });

  it('starts cooldown at acceptance and does not extend it on silent updates or failures', async () => {
    const os = system();
    let now = 10000;
    const cards = new BrowserNotificationCards(
      os.registration,
      async () => 'cooldown_5s',
      () => now,
    );
    await cards.show(descriptor, 11, login);
    expect(os.showNotification.mock.lastCall?.[1]?.silent).toBe(false);
    now += 4999;
    await cards.show(descriptor, 11, login);
    expect(os.showNotification.mock.lastCall?.[1]?.silent).toBe(true);
    now += 1;
    os.showNotification.mockRejectedValueOnce(new Error('denied'));
    await expect(cards.show(descriptor, 11, login)).rejects.toThrow('denied');
    await cards.show(descriptor, 11, login);
    expect(os.showNotification.mock.lastCall?.[1]?.silent).toBe(false);
  });

  it('once-per-thread survives updates but dismissal creates fresh eligibility', async () => {
    const os = system();
    const cards = new BrowserNotificationCards(
      os.registration,
      async () => 'once_per_thread',
    );
    const id = await cards.show(descriptor, 11, login);
    await cards.show(descriptor, 11, login);
    expect(os.showNotification.mock.lastCall?.[1]?.silent).toBe(true);
    os.active.get(id!)!.close();
    await cards.show(descriptor, 11, login);
    expect(os.showNotification.mock.lastCall?.[1]?.silent).toBe(false);
  });

  it('recovers an existing instance after worker restart and replaces it', async () => {
    const os = system();
    const first = await new BrowserNotificationCards(os.registration).show(
      descriptor,
      11,
      login,
    );
    const second = await new BrowserNotificationCards(os.registration).show(
      { ...descriptor, body: 'Updated' },
      11,
      login,
    );
    expect(second).toBe(first);
    expect(os.active.size).toBe(1);
    expect(os.active.get(first!)?.body).toBe('Updated');
  });

  it('dismissal and business removal recreate a fresh instance', async () => {
    const os = system();
    const cards = new BrowserNotificationCards(os.registration);
    const first = await cards.show(descriptor, 11, login);
    os.active.get(first!)!.close();
    const second = await cards.show(descriptor, 11, login);
    expect(second).not.toBe(first);
    await cards.remove({ kind: 'thread', threadId: 7 }, login);
    expect(os.active.size).toBe(0);
    expect(await cards.show(descriptor, 11, login)).not.toBe(second);
  });

  it('rejected submission preserves existing content and does not create a phantom card', async () => {
    const os = system();
    const cards = new BrowserNotificationCards(os.registration);
    os.showNotification.mockRejectedValueOnce(new Error('denied'));
    await expect(cards.show(descriptor, 11, login)).rejects.toThrow('denied');
    expect(os.active.size).toBe(0);
    const id = await cards.show(descriptor, 11, login);
    os.showNotification.mockRejectedValueOnce(new Error('failed update'));
    await expect(
      cards.show({ ...descriptor, body: 'Updated' }, 11, login),
    ).rejects.toThrow('failed update');
    expect(os.active.get(id!)?.body).toBe('First');
  });

  it('clears only cards owned by other login sessions', async () => {
    const os = system();
    const cards = new BrowserNotificationCards(os.registration);
    const mine = await cards.show(descriptor, 11, login);
    const other = await cards.show(descriptor, 11, '22222222-2222-4222-8222-222222222222');
    await cards.clearOtherSessions(login);
    expect(os.active.has(mine!)).toBe(true);
    expect(os.active.has(other!)).toBe(false);
  });
});
