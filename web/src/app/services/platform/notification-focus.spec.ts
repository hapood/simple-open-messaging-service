import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ChatboxActivationService } from '../chatbox-activation.service';
import { ForegroundPresentation } from '../foreground-presentation.service';
import { SessionLifecycleService } from '../session-lifecycle.service';
import { createSessionCacheDescriptor } from '../session/session-identity';
import { SOMS_NOTIF_MSG } from '../sw-notif-protocol';
import { BrowserHomeNotifications } from './browser-home-notifications';
import { nativeTauriFixture } from './internal/native-ipc.test-helper';
import { nativeNotificationHost } from './notification-host.adapter';

describe('notification focus queries', () => {
  it('answers the worker from current focus and activation, never a previous login', () => {
    const focused = signal(true);
    TestBed.configureTestingModule({ providers: [
      { provide: ForegroundPresentation, useValue: { focused } },
    ] });
    const sessions = TestBed.inject(SessionLifecycleService);
    const loginSessionId = createSessionCacheDescriptor().id;
    sessions.bindSession(loginSessionId);
    TestBed.inject(BrowserHomeNotifications);
    const registration = TestBed.inject(ChatboxActivationService).register(
      signal({ kind: 'chat' as const, threadId: 19 }),
    );
    registration.activate();
    const query = () => {
      const channel = new MessageChannel();
      const reply = vi.spyOn(channel.port2, 'postMessage');
      navigator.serviceWorker.dispatchEvent(new MessageEvent('message', {
        data: { type: SOMS_NOTIF_MSG.FOCUSED_THREAD, loginSessionId },
        ports: [channel.port2],
      }));
      channel.port1.close();
      return reply;
    };
    expect(query()).toHaveBeenCalledWith({ loginSessionId, threadId: 19 });
    focused.set(false);
    expect(query()).toHaveBeenCalledWith({ loginSessionId, threadId: null });
    sessions.invalidateSession();
    expect(query()).not.toHaveBeenCalled();
  });

  it('correlates each native reply with the request and skips expired sessions', async () => {
    const saved = window.__TAURI__;
    const invoke = vi.fn().mockResolvedValue(undefined);
    const listen = vi.fn().mockResolvedValue(() => {});
    window.__TAURI__ = nativeTauriFixture({ core: { invoke }, event: { listen } });
    try {
      const stop = await nativeNotificationHost.answerFocusQueries(id => id === 'session' ? 19 : undefined);
      const [event, handle] = listen.mock.calls[0];
      expect(event).toBe('notification-focus-query');
      handle({ payload: { requestId: '1', sessionUuid: 'expired' } });
      handle({ payload: { requestId: '2', sessionUuid: 'session' } });
      expect(invoke).toHaveBeenCalledExactlyOnceWith('notification_focus_reply', {
        requestId: '2', sessionUuid: 'session', threadId: 19,
      });
      stop();
    } finally {
      window.__TAURI__ = saved;
    }
  });
});
