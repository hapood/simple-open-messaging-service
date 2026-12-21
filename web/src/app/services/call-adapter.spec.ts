import { HttpClient } from '@angular/common/http';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { CallAdapterService } from './call-adapter.service';
import { IDLE_CALL, UnsupportedCallAdapter } from './call-adapter';
import { UnsupportedCapabilityError } from './platform/unsupported-capability-error';
import { ToastService } from './toast.service';
import { PLATFORM, type PlatformCall } from './platform-bridge';

const call: PlatformCall = {
  initiate: vi.fn(),
  accept: vi.fn(),
  decline: vi.fn(),
  cancel: vi.fn(),
  end: vi.fn(),
  setMuted: vi.fn(),
  upgradeToVideo: vi.fn(),
  switchCamera: vi.fn(),
  setCameraEnabled: vi.fn(),
  setVideoRect: vi.fn(),
  setSelfVideoPosition: vi.fn(),
  swapVideo: vi.fn(),
  getSnapshot: () => '{}',
  setSpeakerEnabled: vi.fn(),
  setInAppFloat: vi.fn(),
};

describe('unsupported calling', () => {
  it('rejects commands instead of reporting silent success', () => {
    const adapter = new UnsupportedCallAdapter();
    expect(() => adapter.initiate()).toThrow(UnsupportedCapabilityError);
    expect(() => adapter.accept()).toThrow(UnsupportedCapabilityError);
    expect(() => adapter.setMuted()).toThrow(UnsupportedCapabilityError);
    expect(adapter.snapshot()).toEqual(IDLE_CALL);
  });
});

describe('Android call snapshot forwarding', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: PLATFORM, useValue: { kind: 'android', call } },
        { provide: HttpClient, useValue: {} },
        { provide: ToastService, useValue: {} },
        { provide: TranslocoService, useValue: {} },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
  });

  it('uses the injected capability and makes retained native callbacks harmless after disposal', () => {
    const adapter = TestBed.inject(CallAdapterService);
    adapter.accept('injected-call');
    expect(call.accept).toHaveBeenCalledWith('injected-call');
    const listener = vi.fn();
    adapter.setSnapshotListener(listener);
    const retained = window.__SOMS_CALL_EVENT__!;
    TestBed.resetTestingModule();
    retained({ ...IDLE_CALL });
    window.__SOMS_CALL_EVENT__!({ ...IDLE_CALL });
    expect(listener).not.toHaveBeenCalled();
  });

  it('forwards native pushes to the shared snapshot listener and keeps the page hook on unsubscribe', () => {
    const listener = vi.fn().mockName('snapshotListener');
    const adapter = TestBed.inject(CallAdapterService);
    adapter.setSnapshotListener(listener);

    const push = {
      ...IDLE_CALL,
      phase: 'connected' as const,
      callSid: 'native-call',
    };
    window.__SOMS_CALL_EVENT__!(push);
    expect(listener).toHaveBeenCalledExactlyOnceWith(push);

    // Kotlin calls the hook for the WebView's whole lifetime, so unsubscribing only stops forwarding.
    adapter.setSnapshotListener(undefined);
    expect(() => window.__SOMS_CALL_EVENT__!({ ...IDLE_CALL })).not.toThrow();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
