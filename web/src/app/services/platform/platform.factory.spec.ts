import { afterEach, describe, expect, it, vi } from 'vitest';
import { nativeTauriFixture } from './internal/native-ipc.test-helper';
import { bootstrapPlatform } from './platform.factory';

describe('platform launch cover', () => {
  afterEach(() => {
    document.querySelector('.app-splash')?.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(['browser', 'Android', 'Macintosh'])(
    'keeps the cover through theme changes and removes it before ready IPC on %s',
    async (host) => {
      const cover = document.createElement('div');
      cover.className = 'app-splash';
      document.body.append(cover);
      const visibilityAtInvoke: boolean[] = [];
      const invoke = vi.fn(async () => {
        visibilityAtInvoke.push(cover.isConnected);
      });
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(host);
      vi.stubGlobal('__TAURI_INTERNALS__', host === 'browser' ? undefined : {});
      vi.stubGlobal('__TAURI__', nativeTauriFixture({ core: { invoke } }));
      const launch = bootstrapPlatform().launch;
      await launch.report({ kind: 'theme', mode: 'dark' });
      expect(cover.isConnected).toBe(true);
      await launch.report({ kind: 'ready' });
      expect(cover.isConnected).toBe(false);
      if (host === 'browser') {
        expect(invoke).not.toHaveBeenCalled();
      } else {
        expect(visibilityAtInvoke).toEqual([true, false]);
      }
    },
  );
});
