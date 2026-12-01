import { provideZonelessChangeDetection, type Signal } from '@angular/core';
import { SessionStateService } from './session-state.service';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { AuthService } from './auth.service';
import { PushRegistrationService } from './push-registration.service';
import { SseLifecycleService } from './sse-lifecycle.service';
import { WebsocketService } from './websocket.service';
import { ThreadRepository } from './thread-store.service';
import { BROWSER_SESSION } from './browser-session.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { createSessionCacheDescriptor } from './session/session-identity';
import { apiOrigin } from './runtime';

describe('SseLifecycleService application orchestration', () => {
  const originalOrigin = apiOrigin();
  let auth: {
    loggedIn: Signal<boolean>;
    isLoggedIn: () => boolean;
    redoLoginAuth: ReturnType<typeof vi.fn>;
    restoreSession: ReturnType<typeof vi.fn>;
  };
  let ws: {
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    forcedLogout$: Subject<string | undefined>;
    eventSubject: Subject<any>;
  };
  let onEvent: ReturnType<typeof vi.fn>;
  let browserOwner: {
    currentSession: ReturnType<typeof createSessionCacheDescriptor> | null;
    bindIdentity: ReturnType<typeof vi.fn>;
  };

  let session: SessionStateService;

  beforeEach(() => {
    session = new SessionStateService();
    auth = {
      loggedIn: session.loggedIn,
      isLoggedIn: () => session.isLoggedIn(),
      redoLoginAuth: vi.fn(),
      restoreSession: vi.fn(async () => {}),
    };
    ws = {
      connect: vi.fn(),
      disconnect: vi.fn(),
      forcedLogout$: new Subject(),
      eventSubject: new Subject(),
    };
    onEvent = vi.fn();
    browserOwner = {
      currentSession: null,
      bindIdentity: vi.fn().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: BROWSER_SESSION, useValue: browserOwner },
        { provide: AuthService, useValue: auth },
        { provide: SessionStateService, useValue: session },
        { provide: ThreadRepository, useValue: {} },
        { provide: WebsocketService, useValue: ws },
        { provide: PushRegistrationService, useValue: { onEvent } },
      ],
    });
    TestBed.inject(SseLifecycleService);
    TestBed.tick();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    apiOrigin.set(originalOrigin);
    document.cookie = 'logged_in=; Max-Age=0; Path=/';
  });

  it('owns admission, clearing, and origin changes without trusting a cookie hint', () => {
    document.cookie = 'logged_in=1; Path=/';
    expect(session.hasBrowserSessionHint()).toBe(true);
    expect(ws.connect).not.toHaveBeenCalled();
    apiOrigin.set('http://localhost:4101');
    TestBed.tick();
    expect(ws.connect).not.toHaveBeenCalled();
    session.admit({ userId: 42, account: 'me', namespaceId: 0 });
    TestBed.tick();
    expect(ws.connect).toHaveBeenCalledOnce();
    ws.disconnect.mockClear();
    apiOrigin.set('http://localhost:4102');
    TestBed.tick();
    expect(ws.disconnect).toHaveBeenCalledOnce();
    expect(ws.connect).toHaveBeenCalledTimes(2);
    session.clear();
    TestBed.tick();
    expect(ws.disconnect).toHaveBeenCalledTimes(2);
    expect(session.hasBrowserSessionHint()).toBe(true);
    apiOrigin.set('http://localhost:4103');
    TestBed.tick();
    expect(ws.connect).toHaveBeenCalledTimes(2);
  });

  it('subscribes before restoration and routes forced logout and HELLO to their owners', async () => {
    const session = createSessionCacheDescriptor();
    browserOwner.currentSession = session;
    TestBed.inject(SessionLifecycleService).bindSession(session.id);
    auth.restoreSession.mockImplementation(async () => {
      ws.eventSubject.next({
        event: 'HELLO',
        data: { userId: 42, sessionId: 11 },
      });
      ws.forcedLogout$.next('device_revoke');
    });
    await TestBed.inject(SseLifecycleService).restoreSession();
    expect(browserOwner.bindIdentity).toHaveBeenCalledWith({
      userId: 42,
      serverSessionId: 11,
    });
    expect(onEvent).toHaveBeenCalledWith('HELLO', {
      userId: 42,
      sessionId: 11,
    });
    expect(auth.redoLoginAuth).toHaveBeenCalledExactlyOnceWith();
    TestBed.resetTestingModule();
    ws.forcedLogout$.next('late');
    ws.eventSubject.next({ event: 'HELLO' });
    expect(auth.redoLoginAuth).toHaveBeenCalledOnce();
    expect(onEvent).toHaveBeenCalledOnce();
  });

  it('removes the browser foreground listener on teardown', () => {
    document.dispatchEvent(new Event('visibilitychange'));
    expect(ws.connect).toHaveBeenCalledOnce();
    TestBed.resetTestingModule();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(ws.connect).toHaveBeenCalledOnce();
  });
});
