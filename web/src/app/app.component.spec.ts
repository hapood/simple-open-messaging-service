import { AppComponent } from './app.component';
import { NavigationEnd } from '@angular/router';
import { Subject } from 'rxjs';
import type { PlatformLaunch } from './services/platform-bridge';

describe('AppComponent context menu', () => {
  function contextMenu(target: Element): MouseEvent {
    const event = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return event;
  }

  it('prevents the browser native context menu outside editable controls', () => {
    const target = document.createElement('div');
    const event = contextMenu(target);

    AppComponent.prototype.preventNativeContextMenu(event);

    expect(event.defaultPrevented).toBe(true);
  });

  for (const selector of ['input', 'textarea', 'contenteditable'] as const) {
    it(`keeps the native context menu for ${selector}`, () => {
      const target = document.createElement(
        selector === 'contenteditable' ? 'div' : selector,
      );
      if (selector === 'contenteditable')
        target.setAttribute('contenteditable', 'true');
      const event = contextMenu(target);

      AppComponent.prototype.preventNativeContextMenu(event);

      expect(event.defaultPrevented).toBe(false);
    });
  }
});

describe('web startup route handoff', () => {
  const originalTauri = window.__TAURI__;
  const originalTauriInternals = window.__TAURI_INTERNALS__;
  afterEach(() => {
    window.__TAURI__ = originalTauri;
    window.__TAURI_INTERNALS__ = originalTauriInternals;
    vi.restoreAllMocks();
  });

  function setup(url: string, navigated = true, loggedIn = false) {
    const events = new Subject<unknown>();
    const report = vi.fn<PlatformLaunch['report']>().mockResolvedValue();
    const launch: PlatformLaunch = { report };
    const context = {
      platform: { launch },
      router: { url, navigated, events },
      auth: { isLoggedIn: () => loggedIn },
      config: { ensureLoaded: vi.fn().mockResolvedValue(undefined) },
      conversations: { load: vi.fn().mockResolvedValue(undefined) },
      applicationRef: { whenStable: vi.fn().mockResolvedValue(undefined) },
      startup: {
        setLaunchMode: vi.fn(),
        setStage: vi.fn(),
        failed: vi.fn(() => false),
        fail: vi.fn(),
      },
      notificationPermission: {
        markLaunchReady: vi.fn(),
      },
    };
    const finish = context.notificationPermission.markLaunchReady;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      queueMicrotask(() => callback(0));
      return 1;
    });
    const run = () =>
      (
        AppComponent.prototype as unknown as {
          finishWebStartupWhenReady: () => Promise<void>;
        }
      ).finishWebStartupWhenReady.call(context);
    return { context, events, finish, report, run };
  }

  it('keeps the web gate until the async initial route completes', async () => {
    const { context, events, finish, report, run } = setup('/config', false);
    const ready = run();
    await vi.waitFor(() =>
      expect(report).toHaveBeenCalledWith({ kind: 'ready' }),
    );
    expect(context.startup.setLaunchMode).toHaveBeenCalledWith('brand-intro');
    expect(finish).not.toHaveBeenCalled();
    expect(context.applicationRef.whenStable).not.toHaveBeenCalled();
    events.next(new NavigationEnd(1, '/', '/config'));
    await ready;
    expect(context.config.ensureLoaded).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledOnce();
  });

  it('first-run setup never waits for a remote login config', async () => {
    const { context, finish, report, run } = setup('/config');
    await run();
    expect(context.config.ensureLoaded).not.toHaveBeenCalled();
    expect(context.conversations.load).not.toHaveBeenCalled();
    expect(context.startup.setLaunchMode).toHaveBeenNthCalledWith(
      1,
      'brand-intro',
    );
    expect(context.startup.setLaunchMode).toHaveBeenLastCalledWith('ready');
    expect(finish).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledExactlyOnceWith({ kind: 'ready' });
  });

  it('logged-in startup uses brand-intro and waits for thread list items to load before ready', async () => {
    const { context, finish, run } = setup('/', true, true);
    let resolveThreads!: () => void;
    context.conversations.load.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveThreads = resolve;
      }),
    );
    const ready = run();
    await vi.waitFor(() =>
      expect(context.conversations.load).toHaveBeenCalledOnce(),
    );
    expect(context.startup.setLaunchMode).toHaveBeenCalledWith('brand-intro');
    expect(context.startup.setStage).toHaveBeenCalledWith('threads');
    expect(context.startup.setLaunchMode).not.toHaveBeenCalledWith('ready');
    expect(finish).not.toHaveBeenCalled();
    resolveThreads();
    await ready;
    expect(context.startup.setStage).toHaveBeenLastCalledWith('interface');
    expect(context.startup.setLaunchMode).toHaveBeenLastCalledWith('ready');
    expect(finish).toHaveBeenCalledOnce();
  });

  it('does not publish readiness after startup has failed', async () => {
    const { context, finish, run } = setup('/config');
    context.startup.failed.mockReturnValue(true);
    await run();
    expect(finish).not.toHaveBeenCalled();
    expect(
      context.notificationPermission.markLaunchReady,
    ).not.toHaveBeenCalled();
  });

  it('closes the Angular gate and logs the web startup failure', () => {
    const { context } = setup('/config');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = new Error('paint failed');
    (
      AppComponent.prototype as unknown as {
        failStartup: (error: unknown) => void;
      }
    ).failStartup.call(context, error);
    expect(context.startup.fail).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith('[bootstrap] failed', error);
  });

  it('login waits for its configuration before publishing readiness', async () => {
    const { context, finish, run } = setup('/auth/login');
    let configured!: () => void;
    context.config.ensureLoaded.mockReturnValue(
      new Promise<void>((resolve) => {
        configured = resolve;
      }),
    );
    const ready = run();
    await vi.waitFor(() =>
      expect(context.config.ensureLoaded).toHaveBeenCalledOnce(),
    );
    expect(finish).not.toHaveBeenCalled();
    configured();
    await ready;
    expect(context.config.ensureLoaded).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledOnce();
  });
});
