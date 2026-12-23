import { TestBed } from '@angular/core/testing';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  injectPlatform,
  applySafeInsets,
  PLATFORM,
  type PlatformBridge,
} from './platform-bridge';
import { UnsupportedCapabilityError } from './platform/unsupported-capability-error';
import { NativeVideoService } from './native-video.service';
import { bootstrapPlatform } from './platform/platform.factory';

const path = `/uploads/msg-assets/ab/ab/${'ab'.repeat(32)}?threadId=7&seq=9`;

function host(kind: 'browser' | 'desktop' | 'android'): void {
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: kind === 'android' ? 'Android WebView' : 'Desktop',
  });
  if (kind === 'browser') delete window.__TAURI_INTERNALS__;
  else window.__TAURI_INTERNALS__ = {};
}

describe('unified runtime capabilities', () => {
  const userAgent = navigator.userAgent;
  const internals = window.__TAURI_INTERNALS__;
  const tauri = window.__TAURI__;
  const shell = window.SomsShell;
  const fcm = window.SomsFcm;
  const share = window.SomsShare;
  const media = window.SomsMedia;
  const upload = window.SomsUpload;
  const call = window.SomsCall;
  const video = window.SomsVideo;

  beforeEach(() => {
    TestBed.resetTestingModule();
    host('browser');
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: userAgent,
    });
    window.__TAURI_INTERNALS__ = internals;
    window.__TAURI__ = tauri;
    window.SomsShell = shell;
    window.SomsFcm = fcm;
    window.SomsShare = share;
    window.SomsMedia = media;
    window.SomsUpload = upload;
    window.SomsCall = call;
    window.SomsVideo = video;
    vi.restoreAllMocks();
  });

  describe('clipboard', () => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    function setClipboard(value: PlatformBridge['clipboard'] | undefined) {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value });
    }
    afterEach(() => {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    });

    it.each(['browser', 'desktop', 'android'] as const)(
      'writes through the %s host clipboard',
      async (kind) => {
        host(kind);
        const writeText = vi.fn(async (_text: string) => {});
        setClipboard({ writeText });
        await TestBed.inject(PLATFORM).clipboard.writeText('a\nb');
        expect(writeText).toHaveBeenCalledWith('a\nb');
      },
    );

    it('rejects explicitly when the clipboard is unavailable', async () => {
      setClipboard(undefined);
      await expect(bootstrapPlatform().clipboard.writeText('text')).rejects.toThrow(
        new UnsupportedCapabilityError('clipboard.writeText'),
      );
    });
  });

  it('shares the bootstrap facade and preserves the host of captured operations', () => {
    const platform = bootstrapPlatform();
    expect(TestBed.inject(PLATFORM)).toBe(platform);
    const browserClient = platform.sessionClient;
    host('android');
    expect(platform.sessionClient()).toBe('app');
    expect(browserClient()).toBe('web');
    expect(window.__SOMS_VIEWPORT__).toBeTypeOf('function');
    expect(window.__SOMS_MEDIA_SAVE_RESULT__).toBeTypeOf('function');
  });

  it('reads session identity from the live injected platform at each operation', () => {
    const platform = TestBed.runInInjectionContext(injectPlatform);
    expect(platform.sessionClient()).toBe('web');
    host('desktop');
    expect(platform.sessionClient()).toBe('desktop');
    host('android');
    expect(platform.sessionClient()).toBe('app');
  });

  it.each(['android', 'desktop'] as const)(
    'delegates %s exit and external URLs to Rust',
    async (kind) => {
      host(kind);
      const invoke = vi.fn(async () => undefined);
      window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
      const platform = TestBed.inject(PLATFORM);
      await platform.exitApplication();
      expect(invoke).toHaveBeenLastCalledWith('exit_app', undefined);
      await platform.openExternalUrl('mailto:a@example.com');
      expect(invoke).toHaveBeenLastCalledWith('open_external_url', {
        url: 'mailto:a@example.com',
      });
    },
  );

  it('keeps browser external opening but rejects exit and native streaming', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    const platform = TestBed.inject(PLATFORM);
    await platform.openExternalUrl('https://example.com');
    expect(open).toHaveBeenCalledExactlyOnceWith(
      'https://example.com',
      '_blank',
      'noopener,noreferrer',
    );
    await expect(platform.exitApplication()).rejects.toBeInstanceOf(
      UnsupportedCapabilityError,
    );
    await expect(platform.createLocalVideoStream(path)).rejects.toBeInstanceOf(
      UnsupportedCapabilityError,
    );
    expect(close).not.toHaveBeenCalled();
    host('desktop');
    await expect(platform.createLocalVideoStream(path)).rejects.toBeInstanceOf(
      UnsupportedCapabilityError,
    );
  });

  it('allocates Android video routes only for valid contextual CAS paths and propagates failure', async () => {
    host('android');
    const stream = { streamUrl: 'http://127.0.0.1/video/route' };
    const invoke = vi.fn(async () => stream);
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    const platform = TestBed.inject(PLATFORM);
    expect(
      await platform.createLocalVideoStream('https://example.com/video.mp4'),
    ).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
    expect(await platform.createLocalVideoStream(path)).toBe(stream);
    expect(invoke).toHaveBeenCalledExactlyOnceWith(
      'create_native_video_stream',
      { path },
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    invoke.mockRejectedValueOnce(new Error('route failed'));
    await expect(platform.createLocalVideoStream(path)).rejects.toThrow(
      'route failed',
    );
  });

  it.each(['browser', 'desktop'] as const)(
    'exposes required Android methods on %s but rejects them explicitly',
    (kind) => {
      host(kind);
      delete window.SomsShell;
      delete window.SomsFcm;
      delete window.SomsShare;
      delete window.SomsMedia;
      delete window.SomsUpload;
      delete window.SomsCall;
      delete window.SomsVideo;
      const platform = TestBed.inject(PLATFORM);
      for (const operation of [
        () => platform.shell.backgroundTask(),
        () => platform.fcm.retryNow(),
        () => platform.share.getPending(),
        () => platform.media.save('id', '/media', 'file', '', 'task'),
        () => platform.upload.pickFile('id'),
        () => platform.call.getSnapshot(),
        () => platform.video.open('/video', 'digest'),
        () => platform.recording.listen(vi.fn()),
      ])
        expect(operation).toThrow(UnsupportedCapabilityError);
      expect(window.SomsShell).toBeUndefined();
      expect(window.SomsFcm).toBeUndefined();
      expect(window.SomsCall).toBeUndefined();
    },
  );

  it('fails every selected Android bridge when the host forgot to install it', async () => {
    host('android');
    delete window.__TAURI__;
    delete window.SomsShell;
    delete window.SomsFcm;
    delete window.SomsShare;
    delete window.SomsMedia;
    delete window.SomsUpload;
    delete window.SomsCall;
    delete window.SomsVideo;
    const platform = TestBed.inject(PLATFORM);
    const operations: Array<[string, () => unknown]> = [
      ['SomsShell', () => platform.shell.backgroundTask()],
      ['SomsFcm', () => platform.fcm.retryNow()],
      ['SomsShare', () => platform.share.getPending()],
      [
        'SomsMedia',
        () => platform.media.save('id', '/media', 'file', '', 'task'),
      ],
      ['SomsUpload', () => platform.upload.pickFile('id')],
      ['SomsCall', () => platform.call.getSnapshot()],
      ['SomsVideo', () => platform.video.open('/video', 'digest')],
    ];
    for (const [name, operation] of operations)
      expect(operation).toThrow(`${name} bridge is unavailable`);
    await expect(platform.recording.listen(vi.fn())).rejects.toThrow(
      'Tauri bridge is unavailable',
    );
    await expect(platform.exitApplication()).rejects.toThrow(
      'Tauri bridge is unavailable',
    );
    await expect(platform.mediaCache.clear()).rejects.toThrow(
      'SomsShell bridge is unavailable',
    );
    expect(window.__TAURI__).toBeUndefined();
  });

  it('does not swallow missing Android bootstrap ports or poison later keyboard starts', () => {
    const platform = TestBed.inject(PLATFORM);
    delete window.SomsShell;
    expect(() => applySafeInsets(platform)).not.toThrow();
    host('android');
    expect(() => applySafeInsets(platform)).toThrow(
      'SomsShell bridge is unavailable',
    );
    platform.keyboard.stop();
    expect(() => platform.keyboard.start()).toThrow(
      'SomsShell bridge is unavailable',
    );
    expect(() => platform.keyboard.start()).toThrow(
      'SomsShell bridge is unavailable',
    );
    platform.keyboard.stop();
  });

  it('validates a supported Android method and preserves the host receiver', () => {
    host('android');
    const bridge: NonNullable<Window['SomsShare']> = {
      getPending() {
        expect(this).toBe(bridge);
        return 'pending';
      },
      acknowledge: vi.fn(() => true),
    };
    window.SomsShare = bridge;
    const share = TestBed.inject(PLATFORM).share;
    expect(share.getPending()).toBe('pending');
    expect(share.acknowledge('id')).toBe(true);
    expect(bridge.acknowledge).toHaveBeenCalledExactlyOnceWith('id');
    Reflect.deleteProperty(bridge, 'getPending');
    expect(() => share.getPending()).toThrow(
      'SomsShare.getPending bridge is unavailable',
    );
  });

  it('uses the injected capability for video and preserves the player fallback on failure', async () => {
    const createLocalVideoStream = vi
      .fn<PlatformBridge['createLocalVideoStream']>()
      .mockResolvedValue({ streamUrl: 'injected-route' });
    const platform = TestBed.runInInjectionContext(injectPlatform);
    const override: PlatformBridge = new Proxy(platform, {
      get(target, key) {
        return key === 'createLocalVideoStream'
          ? createLocalVideoStream
          : Reflect.get(target, key);
      },
    });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: PLATFORM, useValue: override }],
    });
    const service = TestBed.inject(NativeVideoService);
    expect(await service.stream(path)).toEqual({ streamUrl: 'injected-route' });
    expect(createLocalVideoStream).toHaveBeenCalledExactlyOnceWith(path);
    createLocalVideoStream.mockRejectedValueOnce(
      new UnsupportedCapabilityError('createLocalVideoStream'),
    );
    expect(await service.stream(path)).toBeNull();
  });
});
