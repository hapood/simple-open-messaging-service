import { afterEach, describe, expect, it, vi } from 'vitest';
import { bootstrapPlatform } from './platform.factory';
import { nativeTauriFixture } from './internal/native-ipc.test-helper';
import { UnsupportedCapabilityError } from './unsupported-capability-error';

const manifest = {
  app: 'test',
  server: '',
  platform: 'desktop' as const,
  origin: 'https://example.test',
  at: 123,
};

describe('diagnostics platform capability', () => {
  const originalAgent = navigator.userAgent;
  const originalInternals = window.__TAURI_INTERNALS__;
  const originalTauri = window.__TAURI__;
  afterEach(() => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: originalAgent,
    });
    window.__TAURI_INTERNALS__ = originalInternals;
    window.__TAURI__ = originalTauri;
  });

  function host(kind: 'browser' | 'desktop' | 'android') {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: kind === 'android' ? 'Android' : 'Desktop',
    });
    if (kind === 'browser') delete window.__TAURI_INTERNALS__;
    else window.__TAURI_INTERNALS__ = {};
  }

  it('explicitly rejects browser commands without native IPC', async () => {
    host('browser');
    const invoke = vi.fn();
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    const diagnostics = bootstrapPlatform().diagnostics;
    expect(diagnostics.sources).toEqual([]);
    await expect(diagnostics.readLog('rust', 20)).rejects.toBeInstanceOf(
      UnsupportedCapabilityError,
    );
    await expect(diagnostics.upload(manifest)).rejects.toBeInstanceOf(
      UnsupportedCapabilityError,
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(['android', 'desktop'] as const)(
    'routes %s commands and exact payloads through Rust',
    async (kind) => {
      host(kind);
      const tail = { path: 'native.log', content: 'entry' };
      const invoke = vi
        .fn()
        .mockResolvedValueOnce(tail)
        .mockResolvedValueOnce(42);
      window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
      const diagnostics = bootstrapPlatform().diagnostics;
      expect(diagnostics.sources).toEqual(
        kind === 'android' ? ['rust', 'kotlin'] : ['rust'],
      );
      await expect(diagnostics.readLog('rust', 2000)).resolves.toEqual(tail);
      await expect(diagnostics.upload(manifest)).resolves.toBe(42);
      expect(invoke.mock.calls).toEqual([
        ['read_native_log', { source: 'rust', tailLines: 2000 }],
        ['report_diagnostics', { manifest }],
      ]);
    },
  );

  it('keeps captured native capability across host changes and rejects desktop Kotlin', async () => {
    host('desktop');
    const diagnostics = bootstrapPlatform().diagnostics;
    host('browser');
    const invoke = vi.fn().mockResolvedValue({ path: '', content: '' });
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
    await diagnostics.readLog('rust', 10);
    await expect(diagnostics.readLog('kotlin', 10)).rejects.toBeInstanceOf(
      UnsupportedCapabilityError,
    );
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(bootstrapPlatform().diagnostics.sources).toEqual([]);
  });

  it('propagates native read and upload failures', async () => {
    host('android');
    const error = new Error('native failure');
    window.__TAURI__ = nativeTauriFixture({ core: { invoke: vi.fn().mockRejectedValue(error) } });
    const diagnostics = bootstrapPlatform().diagnostics;
    await expect(diagnostics.readLog('kotlin', 10)).rejects.toBe(error);
    await expect(diagnostics.upload(manifest)).rejects.toBe(error);
  });
});
