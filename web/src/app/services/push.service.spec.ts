import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { PushService } from './push.service';
import { PushRegistrationService } from './push-registration.service';
import { ThreadNavigationIntentService } from './thread-navigation-intent.service';

const invoke = vi.fn().mockResolvedValue(undefined);

describe('PushService native click delivery', () => {
  const offer = vi.fn<ThreadNavigationIntentService['offer']>();
  const loginSessionId = '11111111-1111-4111-8111-111111111111';
  const receipt = (notificationId: string) => ({
    loginSessionId,
    notificationId,
    target: { kind: 'thread', threadId: 7 },
    latestSeq: 8,
  });
  let service: PushService;

  beforeEach(() => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {},
    });
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android');
    offer.mockClear();
    invoke.mockClear();
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    // No pending-navigation methods: boot must only attach the Rust click hook.
    Object.defineProperty(window, 'SomsFcm', {
      configurable: true,
      value: { getToken: () => null, requestToken: vi.fn() },
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: ThreadNavigationIntentService, useValue: { offer } },
        {
          provide: PushRegistrationService,
          useValue: { setAdapter: vi.fn(), refresh: vi.fn() },
        },
      ],
    });
    service = TestBed.inject(PushService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    delete window.__TAURI_INTERNALS__;
    delete window.__TAURI__;
    delete window.SomsFcm;
    delete window.__SOMS_NOTIFICATION_OPEN__;
    delete window.__SOMS_FCM_TOKEN__;
  });

  it('attaches without polling and consumes the injected OS card identity', async () => {
    service.init();
    expect(offer).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledExactlyOnceWith('notification_click_attached', undefined);
    window.__SOMS_NOTIFICATION_OPEN__!(JSON.stringify(receipt('card-1')));
    expect(offer).toHaveBeenCalledWith(receipt('card-1'), expect.any(Object));
    const reply = offer.mock.calls[0][1];
    expect(reply.isAvailable()).toBe(true);
    await reply.consumed();
    expect(reply.isAvailable()).toBe(false);
    expect(invoke).toHaveBeenLastCalledWith('notification_click_consumed', {
      loginSessionId,
      notificationId: 'card-1',
    });
  });

  it('replaces the available click without acknowledging either on arrival', () => {
    service.init();
    window.__SOMS_NOTIFICATION_OPEN__!(JSON.stringify(receipt('card-1')));
    const first = offer.mock.calls[0][1];
    window.__SOMS_NOTIFICATION_OPEN__!(JSON.stringify(receipt('card-2')));
    expect(first.isAvailable()).toBe(false);
    expect(offer.mock.calls[1][1].isAvailable()).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed and historical payloads without raw navigation', () => {
    service.init();
    for (const raw of [
      '7', '{', 'null',
      JSON.stringify({ id: 'old-tap', target: { kind: 'thread', threadId: 7 }, latestSeq: 8 }),
      JSON.stringify({ ...receipt('card'), loginSessionId: '' }),
      JSON.stringify({ ...receipt('card'), notificationId: '' }),
      JSON.stringify({ ...receipt('card'), latestSeq: -1 }),
      JSON.stringify({ ...receipt('card'), target: { kind: 'thread', threadId: 0 } }),
    ]) {
      window.__SOMS_NOTIFICATION_OPEN__!(raw);
    }
    expect(offer).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
