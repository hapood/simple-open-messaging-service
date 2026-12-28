import { APP_INITIALIZER, ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { appConfig } from '../app.config';
import { AuthService } from './auth.service';
import { ClientStorage } from './client-storage';
import { NativeClientStorage } from './native-client-storage';
import { SseLifecycleService } from './sse-lifecycle.service';
import { WebsocketService } from './websocket.service';
import { SessionStateService } from './session-state.service';
import { SessionStartupService } from './session-startup.service';
import { SessionLifecycleService } from './session-lifecycle.service';
import { parseLoginSessionId } from './session/session-identity';
import { UserService } from './user.service';

/** Exercise the production provider graph, not individually mocked services. Only native IPC is fake. */
describe.each(['browser', 'desktop', 'android'] as const)(
  '%s session bootstrap provider graph',
  (platform) => {
    const originalAgent = navigator.userAgent;
    let realtime: ((event: { payload: unknown }) => void) | undefined;

    async function waitForStartup(): Promise<void> {
      await TestBed.inject(ApplicationInitStatus).donePromise;
      const startup = TestBed.inject(SessionStartupService);
      // The initializer launches restoration without blocking Angular bootstrap.
      await vi.waitFor(() => expect(startup.restoring()).toBe(false));
      expect(startup.failed()).toBe(false);
    }

    beforeEach(() => {
      if (platform === 'browser') {
        TestBed.configureTestingModule({ providers: appConfig.providers });
        return;
      }
      if (platform === 'android') {
        vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
          `${originalAgent} Android`,
        );
        vi.stubGlobal('SomsFcm', {
          getSessionToken: () => null,
          getLoginSessionId: () => null,
          pickActiveOrigin: () => 'http://localhost:3101',
        });
      }
      vi.stubGlobal('__TAURI_INTERNALS__', {});
      vi.stubGlobal('__TAURI__', {
        event: {
          listen: async (
            name: string,
            handler: (event: { payload: unknown }) => void,
          ) => {
            if (name === 'soms-realtime') realtime = handler;
            return () => {
              if (handler === realtime) realtime = undefined;
            };
          },
        },
        core: {
          invoke: vi.fn(
            async (command: string, args?: Record<string, unknown>) => {
              if (command === 'native_db_initialize_account_state')
                return 'd91f007f-10c4-410f-a837-65ba4edff6b5';
              if (command === 'realtime_attach') {
                realtime?.({
                  payload: {
                    ...args,
                    kind: 'event',
                    event: 'HELLO',
                      status: 0,
                      message: 'retained hello',
                      data: {
                        userId: 42,
                        sessionId: 1,
                        stateFeedEndId: 0,
                        threadFeedEndId: 0,
                      },
                  },
                });
                return null;
              }
              if (command === 'get_api_origin') return 'http://localhost:3101';
              if (command === 'is_origin_configured') return false;
              if (command === 'native_db_read_account_state') {
                return {
                  selfProfile: null,
                  selfIdentity: null,
                  composerDrafts: [],
                  threadFeedCursor: null,
                  stateFeedId: null,
                  stateFeedFullThrough: null,
                  profileNamespaceChangeEndId: null,
                  intentRequestEndId: null,
                  intentRequestReadId: null,
                  intentRequestOptimisticReadId: null,
                };
              }
              if (command === 'native_thread_feed_changes') {
                return { states: [], cursor: 0 };
              }
              if (
                command === 'native_db_threads' ||
                command === 'native_db_thread_states'
              )
                return [];
              return null;
            },
          ),
        },
      });
      TestBed.configureTestingModule({ providers: appConfig.providers });
    });

    afterEach(() => {
      TestBed.resetTestingModule();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('constructs auth first and completes the real initializer without a DI cycle', async () => {
      const auth = TestBed.inject(AuthService);
      expect(TestBed.inject(ClientStorage) instanceof NativeClientStorage).toBe(
        platform !== 'browser',
      );
      expect(TestBed.inject(SseLifecycleService)).toBeDefined();
      const init = TestBed.inject(ApplicationInitStatus);
      await waitForStartup();
      expect(init.done).toBe(true);
      expect(auth.loggedIn()).toBe(false);
    });

    if (platform !== 'browser') {
      it('receives cached HELLO during attach after login before any home route mounts', async () => {
        await waitForStartup();
        const storage = TestBed.inject(ClientStorage);
        const establish = vi
          .spyOn(TestBed.inject(UserService), 'establishSession')
          .mockResolvedValue(undefined);
        const loginSessionId = parseLoginSessionId(
          'd91f007f-10c4-410f-a837-65ba4edff6b5',
        );
        TestBed.inject(SessionLifecycleService).bindSession(loginSessionId);
        // Account storage belongs to admission, not the synchronous HELLO consumer.
        await storage.openSession(loginSessionId);
        TestBed.inject(SessionStateService).admit({
          userId: 42,
          account: 'me',
          namespaceId: 0,
        });
        TestBed.tick();
        await vi.waitFor(() =>
          expect(establish).toHaveBeenCalledWith(42, 0, 1),
        );
        expect(TestBed.inject(WebsocketService).helloReady$.value).toBe(true);
      });
    }

    it('constructs storage first without depending on auth or transport', () => {
      TestBed.overrideProvider(APP_INITIALIZER, { useValue: [] });
      expect(TestBed.inject(ClientStorage)).toBeDefined();
      expect(TestBed.inject(AuthService)).toBeDefined();
    });

    it('constructs transport first without depending on auth orchestration', () => {
      TestBed.overrideProvider(APP_INITIALIZER, { useValue: [] });
      const realtime = TestBed.inject(WebsocketService);
      expect(realtime.state()).toBe('closed');
      expect(TestBed.inject(AuthService)).toBeDefined();
      expect(TestBed.inject(SseLifecycleService)).toBeDefined();
    });
  },
);
