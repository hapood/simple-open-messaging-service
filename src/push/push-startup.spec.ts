import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PushService } from './push.service.js';

const mocks = vi.hoisted(() => ({
  proxy: null as string | null,
  cert: vi.fn((_path: string, _agent?: unknown) => ({
    type: 'explicit-service-account',
  })),
  initializeApp: vi.fn(() => ({})),
  getMessaging: vi.fn(() => ({})),
}));
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  existsSync: () => true,
}));
vi.mock('../auth/jwt-secret.js', () => ({
  resolveFileSecret: () => 'isolated-push-startup-key',
  reportGeneratedSecrets: () => {},
}));
vi.mock('../common/startup-config.js', () => ({
  readStartupConfig: () => ({ push: { httpsProxy: mocks.proxy } }),
}));
vi.mock('firebase-admin/app', () => ({
  cert: mocks.cert,
  getApps: () => [],
  getApp: vi.fn(),
  initializeApp: mocks.initializeApp,
}));
vi.mock('firebase-admin/messaging', () => ({
  getMessaging: mocks.getMessaging,
}));

describe('PushService startup credentials', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.proxy = null;
  });

  it('passes the managed service account directly to Firebase without ambient credentials', () => {
    new PushService(
      { db: {} } as never,
      {} as never,
      {} as never,
      '/isolated/firebase.json',
    );
    expect(mocks.cert).toHaveBeenCalledWith(
      '/isolated/firebase.json',
      undefined,
    );
    expect(mocks.initializeApp).toHaveBeenCalledWith({
      credential: { type: 'explicit-service-account' },
    });
    expect(mocks.getMessaging).toHaveBeenCalled();
  });

  it('uses the typed proxy for both credential exchange and messaging transport', () => {
    mocks.proxy = 'http://proxy.example:8080';
    new PushService(
      { db: {} } as never,
      {} as never,
      {} as never,
      '/isolated/firebase.json',
    );
    const agent = mocks.cert.mock.calls[0]?.[1];
    expect(agent).toBeDefined();
    expect(mocks.initializeApp).toHaveBeenCalledWith({
      credential: { type: 'explicit-service-account' },
      httpAgent: agent,
    });
  });
});
