import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('UUID runtime selection', () => {
  it('binds the native method once with its Crypto receiver', async () => {
    const native = vi.fn(function (this: unknown) {
      expect(this).toBe(runtime);
      return '01234567-89ab-4cde-8fab-0123456789ab';
    });
    const runtime = { randomUUID: native, getRandomValues: vi.fn() };
    vi.stubGlobal('crypto', runtime);
    vi.resetModules();
    const { uuid } = await import('./uuid');
    runtime.randomUUID = vi.fn(() => 'replacement');
    expect(uuid()).toBe('01234567-89ab-4cde-8fab-0123456789ab');
    expect(uuid()).toBe('01234567-89ab-4cde-8fab-0123456789ab');
    expect(native).toHaveBeenCalledTimes(2);
    expect(runtime.getRandomValues).not.toHaveBeenCalled();
  });

  it('binds random bytes once and sets UUID version and variant bits', async () => {
    let fill = 255;
    const randomValues = vi.fn(function (this: unknown, bytes: Uint8Array) {
      expect(this).toBe(runtime);
      return bytes.fill(fill--);
    });
    const runtime = { getRandomValues: randomValues };
    vi.stubGlobal('crypto', runtime);
    vi.resetModules();
    const { uuid } = await import('./uuid');
    runtime.getRandomValues = vi.fn(() => { throw new Error('replacement'); });
    expect(uuid()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
    expect(uuid()).toBe('fefefefe-fefe-4efe-befe-fefefefefefe');
    expect(randomValues).toHaveBeenCalledTimes(2);
  });

  it('fails explicitly rather than using a non-cryptographic random source', async () => {
    vi.stubGlobal('crypto', undefined);
    vi.resetModules();
    const { uuid } = await import('./uuid');
    expect(uuid).toThrow('requires a cryptographic random source');
  });
});
