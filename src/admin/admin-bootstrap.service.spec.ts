import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

vi.mock('../auth/password-hasher.service.js', () => ({
  PasswordHasher: class {
    hash = vi.fn().mockResolvedValue('hashed-bootstrap-password');
  },
}));
import { AdminBootstrapService } from './admin-bootstrap.service.js';
import { AdminRole } from '../database/enums.js';
import { PasswordHasher } from '../auth/password-hasher.service.js';
import { account, admin, profileTable as user } from '../database/schema.js';

/**
 * AdminBootstrapService self-seeds the first admin on every app start. These specs lock the operational
 * contract that matters:
 *   1. idempotent — an existing admin is a no-op (no second create, no password needed);
 *   2. no password → WARN + continue, never creates and never throws (the chat product stays up);
 *   3. password present → creates Account at rev 0 + SUPER_ADMIN role with a hashed password, no Profile;
 *   4. a DB failure during seed is swallowed (logged) so the app still boots.
 * Pure-vitest, hand-rolled Drizzle fake (no Nest DI container).
 */
function makeService(opts: {
  existingUser?: { id: number } | null;
  findUniqueError?: Error;
}) {
  const userInsert = vi.fn();
  const accountInsert = vi.fn();
  const adminInsert = vi.fn();
  const findUnique = opts.findUniqueError
    ? vi.fn(async () => {
        throw opts.findUniqueError;
      })
    : vi.fn(async () => opts.existingUser ?? null);
  const database = {
    db: {
      query: { account: { findFirst: findUnique } },
      select: vi.fn(() => {
        const query = {
          from: () => query,
          innerJoin: () => query,
          where: () => query,
          limit: async () => {
            const existing = await findUnique();
            return existing ? [existing] : [];
          },
        };
        return query;
      }),
      insert: vi.fn((table: unknown) => ({
        values:
          table === user
            ? userInsert
            : table === account
              ? accountInsert
              : table === admin
                ? adminInsert
                : vi.fn(),
      })),
    },
  };
  accountInsert.mockImplementation(() => ({
    onConflictDoNothing: vi.fn(() => ({
      returning: vi.fn().mockResolvedValue([{ id: 42 }]),
    })),
  }));
  adminInsert.mockImplementation(() => ({
    onConflictDoNothing: vi.fn().mockResolvedValue(undefined),
  }));
  Object.assign(database.db, {
    transaction: async (fn: (tx: typeof database.db) => unknown) =>
      fn(database.db),
  });
  const passwordHasher = new PasswordHasher();
  const svc = new AdminBootstrapService(database as never, passwordHasher);
  return {
    svc,
    passwordHasher,
    findUnique,
    userInsert,
    accountInsert,
    adminInsert,
  };
}

describe('AdminBootstrapService', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'admin-bootstrap-'));
    mkdirSync(join(root, 'data'));
    vi.spyOn(process, 'cwd').mockReturnValue(root);
    vi.stubEnv('ADMIN_BOOTSTRAP_PASSWORD', 'ignored-environment-password');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it('is a no-op when the bootstrap admin already exists (idempotent; no password needed)', async () => {
    const { svc, userInsert, accountInsert, adminInsert } = makeService({
      existingUser: { id: 42 },
    });
    await expect(svc.onApplicationBootstrap()).resolves.toBeUndefined();
    expect(userInsert).not.toHaveBeenCalled();
    expect(accountInsert).not.toHaveBeenCalled();
    expect(adminInsert).not.toHaveBeenCalled();
  });

  it.each(['absent', 'empty'])(
    'warns and continues when the password file is %s even if the environment password is set',
    async (kind) => {
      if (kind === 'empty') {
        writeFileSync(join(root, 'data', 'admin_bootstrap_password'), '\n');
      }
      const { svc, passwordHasher, userInsert, accountInsert, adminInsert } =
        makeService({
          existingUser: null,
        });
      const warn = vi.spyOn(
        (svc as unknown as { logger: { warn: (m: string) => void } }).logger,
        'warn',
      );
      await expect(svc.onApplicationBootstrap()).resolves.toBeUndefined();
      expect(passwordHasher.hash).not.toHaveBeenCalled();
      expect(userInsert).not.toHaveBeenCalled();
      expect(accountInsert).not.toHaveBeenCalled();
      expect(adminInsert).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalled();
    },
  );

  it('creates the Account at rev 0 + SUPER_ADMIN role without a Profile when the password is set', async () => {
    writeFileSync(
      join(root, 'data', 'admin_bootstrap_password'),
      's3cret-bootstrap-pw',
    );
    const { svc, passwordHasher, userInsert, accountInsert, adminInsert } =
      makeService({
        existingUser: null,
      });
    await svc.onApplicationBootstrap();
    expect(passwordHasher.hash).toHaveBeenCalledWith('s3cret-bootstrap-pw');

    expect(userInsert).not.toHaveBeenCalled();

    expect(accountInsert).toHaveBeenCalledTimes(1);
    const accountCreate = accountInsert.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(accountCreate.account).toBe('admin');
    expect(accountCreate.defaultProfileRev).toBe(0);
    expect(accountCreate.hashPwd).not.toBe('s3cret-bootstrap-pw');
    expect(typeof accountCreate.hashPwd).toBe('string');
    expect((accountCreate.hashPwd as string).length).toBeGreaterThan(0);

    expect(adminInsert).toHaveBeenCalledTimes(1);
    const adminCreate = adminInsert.mock.calls[0][0] as Record<string, unknown>;
    expect(adminCreate.role).toBe(AdminRole.SUPER_ADMIN);
    expect(adminCreate.enabled).toBe(true);
  });

  it('swallows a DB failure during seed so the app still boots (logged, does not throw)', async () => {
    writeFileSync(
      join(root, 'data', 'admin_bootstrap_password'),
      's3cret-bootstrap-pw',
    );
    const { svc } = makeService({
      findUniqueError: new Error('connection refused'),
    });
    const error = vi.spyOn(
      (svc as unknown as { logger: { error: (m: string) => void } }).logger,
      'error',
    );
    await expect(svc.onApplicationBootstrap()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
  });
});
