import { AppDataLifetime } from './app-data-lifetime.service';
import { SessionSupersededError } from './session/session-identity';

describe('AppDataLifetime', () => {
  it('starts active with a stable terminal signal', () => {
    const lifetime = new AppDataLifetime();
    const terminal = lifetime.signal;
    expect(() => lifetime.assertActive()).not.toThrow();
    expect(lifetime.signal).toBe(terminal);
    expect(terminal.aborted).toBe(false);
  });

  it('ends synchronously and irreversibly, notifying cancellation only once', () => {
    const lifetime = new AppDataLifetime();
    const terminal = lifetime.signal;
    const cancelled = vi.fn(() => {
      expect(terminal.aborted).toBe(true);
      expect(() => lifetime.assertActive()).toThrow(SessionSupersededError);
    });
    terminal.addEventListener('abort', cancelled);
    lifetime.end();
    expect(cancelled).toHaveBeenCalledOnce();
    expect(() => lifetime.assertActive()).toThrow(SessionSupersededError);
    lifetime.end();
    lifetime.ngOnDestroy();
    expect(lifetime.signal).toBe(terminal);
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it('ends and notifies cancellation on injector teardown', () => {
    const lifetime = new AppDataLifetime();
    const cancelled = vi.fn();
    lifetime.signal.addEventListener('abort', cancelled);
    lifetime.ngOnDestroy();
    expect(cancelled).toHaveBeenCalledOnce();
    expect(() => lifetime.assertActive()).toThrow(SessionSupersededError);
  });

  it('closes the renderer before requesting document replacement', () => {
    const lifetime = new AppDataLifetime();
    const replace = vi.fn(() => {
      expect(lifetime.signal.aborted).toBe(true);
      expect(() => lifetime.assertActive()).toThrow(SessionSupersededError);
    });
    lifetime.restart(replace);
    expect(replace).toHaveBeenCalledOnce();
  });

  it('permits replacement after terminal end without reopening the old renderer', () => {
    const lifetime = new AppDataLifetime();
    const terminal = lifetime.signal;
    const replace = vi.fn();
    lifetime.end();
    lifetime.restart(replace);
    lifetime.restart(replace);
    lifetime.restart(
      vi.fn(() => {
        throw new Error('duplicate replacement');
      }),
    );
    expect(replace).toHaveBeenCalledOnce();
    expect(lifetime.signal).toBe(terminal);
    expect(() => lifetime.assertActive()).toThrow(SessionSupersededError);
    const nextDocument = new AppDataLifetime();
    expect(() => nextDocument.assertActive()).not.toThrow();
    expect(nextDocument.signal).not.toBe(terminal);
  });

  it('stays closed if document replacement fails and permits retrying replacement', () => {
    const lifetime = new AppDataLifetime();
    const replace = vi.fn<() => void>().mockImplementationOnce(() => {
      throw new Error('blocked');
    });
    expect(() => lifetime.restart(replace)).toThrow('blocked');
    expect(() => lifetime.assertActive()).toThrow(SessionSupersededError);
    lifetime.restart(replace);
    lifetime.restart(replace);
    expect(replace).toHaveBeenCalledTimes(2);
    expect(() => lifetime.assertActive()).toThrow(SessionSupersededError);
  });
});
