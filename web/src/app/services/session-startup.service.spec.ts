import { SessionStartupService } from './session-startup.service';

describe('session startup gate', () => {
  it('keeps routed UI closed until restoration settles', async () => {
    const service = new SessionStartupService();
    let complete!: () => void;
    const pending = service.run(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    expect(service.restoring()).toBe(true);
    complete();
    await pending;
    expect(service.restoring()).toBe(false);
  });

  it('releases retry timers and callbacks on destruction', () => {
    vi.useFakeTimers();
    try {
      const service = new SessionStartupService();
      const retry = vi.fn();
      service.offerRetry(5000, retry);
      service.ngOnDestroy();
      service.retryNow();
      expect(retry).not.toHaveBeenCalled();
      expect(service.retryIn()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds restoration on the logo screen until the database choice returns', async () => {
    const service = new SessionStartupService();
    let release!: () => void;
    const pending = service.run(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const choice = service.decideDatabase('permission', 'cache');
    expect(service.databaseFailure()).toBe('permission');
    expect(service.restoring()).toBe(true);
    service.answerDatabase('rebuild');
    await expect(choice).resolves.toBe('rebuild');
    expect(service.databaseFailure()).toBeNull();
    service.answerDatabase('exit');
    expect(service.databaseRecovery()?.rebuilding).toBe(true);
    expect(service.restoring()).toBe(true);
    service.finishDatabaseRecovery();
    expect(service.databaseRecovery()).toBeNull();
    release();
    await pending;
    expect(service.restoring()).toBe(false);
  });

  it('replaces progress with a fresh decision and cancels it on teardown', async () => {
    const service = new SessionStartupService();
    const choice = service.decideDatabase('structural', 'frontend');
    service.answerDatabase('rebuild');
    await expect(choice).resolves.toBe('rebuild');
    const retry = service.decideDatabase('busy', 'frontend', true);
    expect(service.databaseFailure()).toBe('busy');
    expect(service.databaseRecovery()).toMatchObject({
      scope: 'frontend',
      retry: true,
      rebuilding: false,
    });
    service.ngOnDestroy();
    await expect(retry).resolves.toBe('exit');
    expect(service.databaseRecovery()).toBeNull();
  });

  it('closes an already restored gate and clears backoff on presentation failure', () => {
    const service = new SessionStartupService();
    const retry = vi.fn();
    service.setLaunchMode('ready');
    service.offerRetry(5000, retry);
    service.fail();
    service.retryNow();
    expect(service.restoring()).toBe(true);
    expect(service.failed()).toBe(true);
    expect(service.stage()).toBe('failed');
    expect(service.launchMode()).toBe('pending');
    expect(service.retryIn()).toBeNull();
    expect(retry).not.toHaveBeenCalled();
  });

  it('does not reopen the gate when restoration finishes after a presentation failure', async () => {
    const service = new SessionStartupService();
    let complete!: () => void;
    const pending = service.run(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    service.fail();
    complete();
    await pending;
    expect(service.restoring()).toBe(true);
    expect(service.failed()).toBe(true);
  });

  it('fails closed on unexpected errors', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const service = new SessionStartupService();
      await service.run(async () => {
        throw new Error('failed');
      });
      expect(service.restoring()).toBe(true);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
