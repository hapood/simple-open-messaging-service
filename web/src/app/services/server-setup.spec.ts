import { firstValueFrom, of, Subject } from 'rxjs';
import { nativeTauriFixture } from './platform/internal/native-ipc.test-helper';
import { TestBed } from '@angular/core/testing';
import { PLATFORM, type PlatformBridge } from './platform-bridge';
import type { ServerSetupResult } from './platform/origin';
import {
  beginServerSetup,
  cancelServerSetup,
  checkServerSetup,
  commitServerSetup,
  prepareServerSetup,
} from './server-setup';
import { NativeOrigin } from './platform/origin-runtime';

describe('server setup observables', () => {
  let origin: NativeOrigin;
  const invoke =
    vi.fn<
      (command: string, args?: Record<string, unknown>) => Promise<unknown>
    >();
  beforeEach(() => {
    TestBed.resetTestingModule();
    invoke.mockReset();
    origin = new NativeOrigin();
    window.__TAURI_INTERNALS__ = {};
    window.__TAURI__ = nativeTauriFixture({ core: { invoke } });
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    delete window.__TAURI_INTERNALS__;
    delete window.__TAURI__;
    delete window.SomsSecureStore;
  });

  it('begins an admission and verifies against the requested origin', async () => {
    invoke.mockImplementation((command: string) =>
      command === 'begin_server_setup'
        ? Promise.resolve('setup-1')
        : Promise.resolve({
            primaryOrigin: 'https://server.example',
            lanOrigin: null,
          }),
    );
    await expect(firstValueFrom(beginServerSetup(origin))).resolves.toBe(
      'setup-1',
    );
    await expect(
      firstValueFrom(
        checkServerSetup(origin, 'setup-1', 'https://entered.example'),
      ),
    ).resolves.toMatchObject({ primaryOrigin: 'https://server.example' });
    expect(invoke).toHaveBeenCalledWith('check_server_setup', {
      id: 'setup-1',
      origin: 'https://entered.example',
    });
  });

  it('mirrors the committed pair together', async () => {
    const record = vi.fn();
    window.SomsSecureStore = {
      getApiOrigin: () => null,
      getApiOriginSecondary: () => null,
      recordServerOrigins: record,
    };
    invoke.mockImplementation((command: string) =>
      command === 'commit_server_setup'
        ? Promise.resolve({
            origins: { primary: 'https://server.example', secondary: null },
            active: 'https://server.example',
          })
        : Promise.reject(new Error(`unexpected ${command}`)),
    );
    const result = await firstValueFrom(
      commitServerSetup(origin, 'setup-1', true),
    );
    expect(result.origins.primary).toBe('https://server.example');
    expect(origin.apiOrigin()).toBe('https://server.example');
    expect(origin.apiOriginSecondary()).toBeNull();
    expect(record).toHaveBeenCalledWith(
      'https://server.example',
      null,
      'primary',
    );
  });

  it('commit failures surface to the caller instead of half-applying the mirror', async () => {
    invoke.mockImplementation((command: string) =>
      command === 'commit_server_setup'
        ? Promise.reject(new Error('login is in progress'))
        : Promise.resolve('setup-1'),
    );
    await expect(
      firstValueFrom(commitServerSetup(origin, 'setup-1', true)),
    ).rejects.toThrow('login is in progress');
    expect(origin.apiOrigin()).toBe('');
  });

  it('cancels late admission through the captured owner even after PLATFORM changes', async () => {
    let admit!: (id: string) => void;
    const begin = vi.spyOn(origin, 'beginServerSetup').mockReturnValue(
      new Promise<string>((resolve) => {
        admit = resolve;
      }),
    );
    const cancel = vi.spyOn(origin, 'cancelServerSetup').mockResolvedValue();
    const check = vi.spyOn(origin, 'checkServerSetup');
    const successor = new NativeOrigin();
    const cancelSuccessor = vi.spyOn(successor, 'cancelServerSetup');
    let selected = origin;
    const base = TestBed.inject(PLATFORM);
    const platform: PlatformBridge = new Proxy(base, {
      get(target, key) {
        return key === 'origin' ? selected : Reflect.get(target, key);
      },
    });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: PLATFORM, useValue: platform }],
    });
    const work = prepareServerSetup(
      TestBed.inject(PLATFORM).origin,
      'https://entered',
      () => of(true),
    ).subscribe();
    expect(begin).toHaveBeenCalledOnce();
    work.unsubscribe();
    selected = successor;
    admit('late-operation');
    await vi.waitFor(() =>
      expect(cancel).toHaveBeenCalledExactlyOnceWith('late-operation'),
    );
    expect(cancelSuccessor).not.toHaveBeenCalled();
    expect(check).not.toHaveBeenCalled();
  });

  it('commits and mirrors through the original capability after verification transfers ownership', async () => {
    const decision = new Subject<boolean>();
    vi.spyOn(origin, 'beginServerSetup').mockResolvedValue('setup-1');
    vi.spyOn(origin, 'checkServerSetup').mockResolvedValue({
      primaryOrigin: 'https://committed',
    });
    const result = {
      origins: { primary: 'https://committed', secondary: null },
      active: 'https://committed',
    };
    const commit = vi
      .spyOn(origin, 'commitServerSetup')
      .mockResolvedValue(result);
    const successor = new NativeOrigin();
    const successorCommit = vi.spyOn(successor, 'commitServerSetup');
    const successorMirror = vi.spyOn(successor, 'syncServerOrigins');
    let selected = origin;
    const base = TestBed.inject(PLATFORM);
    const platform: PlatformBridge = new Proxy(base, {
      get(target, key) {
        return key === 'origin' ? selected : Reflect.get(target, key);
      },
    });
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: PLATFORM, useValue: platform }],
    });
    const captured = TestBed.inject(PLATFORM).origin;
    const decide = vi.fn(() => decision);
    const prepared = firstValueFrom(
      prepareServerSetup(captured, 'https://entered', decide),
    );
    await vi.waitFor(() => expect(decide).toHaveBeenCalledOnce());
    selected = successor;
    decision.next(true);
    const operation = await prepared;
    await firstValueFrom(
      commitServerSetup(captured, operation.id, operation.useAdvertised),
    );
    expect(commit).toHaveBeenCalledExactlyOnceWith('setup-1', true);
    expect(origin.apiOrigin()).toBe('https://committed');
    expect(successorCommit).not.toHaveBeenCalled();
    expect(successorMirror).not.toHaveBeenCalled();
  });

  it('cancels dismissed verification and transfers an accepted operation without cancelling', async () => {
    const decision = new Subject<boolean>();
    vi.spyOn(origin, 'beginServerSetup').mockResolvedValue('setup-1');
    vi.spyOn(origin, 'checkServerSetup').mockResolvedValue({
      primaryOrigin: 'https://entered',
    });
    const cancel = vi.spyOn(origin, 'cancelServerSetup').mockResolvedValue();
    const decide = vi.fn(() => decision);
    const work = prepareServerSetup(
      origin,
      'https://entered',
      decide,
    ).subscribe();
    await vi.waitFor(() => expect(decide).toHaveBeenCalledOnce());
    work.unsubscribe();
    expect(cancel).toHaveBeenCalledExactlyOnceWith('setup-1');
    cancel.mockClear();
    const result = await firstValueFrom(
      prepareServerSetup(origin, 'https://entered', () => of(false)),
    );
    expect(result).toEqual({
      id: 'setup-1',
      probe: { primaryOrigin: 'https://entered' },
      useAdvertised: false,
    });
    expect(cancel).not.toHaveBeenCalled();
  });

  it('detaches an abandoned commit without cancelling Rust or publishing a renderer mirror', async () => {
    let complete!: (result: ServerSetupResult) => void;
    const commit = vi.spyOn(origin, 'commitServerSetup').mockReturnValue(
      new Promise<ServerSetupResult>((resolve) => {
        complete = resolve;
      }),
    );
    const mirror = vi.spyOn(origin, 'syncServerOrigins');
    const cancel = vi.spyOn(origin, 'cancelServerSetup');
    const work = commitServerSetup(origin, 'setup-1', true).subscribe();
    work.unsubscribe();
    complete({
      origins: { primary: 'https://committed', secondary: null },
      active: 'https://committed',
    });
    await Promise.resolve();
    expect(commit).toHaveBeenCalledExactlyOnceWith('setup-1', true);
    expect(cancel).not.toHaveBeenCalled();
    expect(mirror).not.toHaveBeenCalled();
  });

  it('cancellation swallows transport errors: nothing is queued or retried', async () => {
    invoke.mockRejectedValue(new Error('renderer gone'));
    await expect(
      firstValueFrom(cancelServerSetup(origin, 'setup-1')),
    ).resolves.toBeUndefined();
  });
});
