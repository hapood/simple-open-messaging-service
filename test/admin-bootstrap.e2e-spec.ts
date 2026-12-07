import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { writeFileSync, rmSync } from 'node:fs';
import { dataDirectory } from '../src/common/data-directory.js';
import { readDatabaseOptions } from '../src/common/runtime-secret.js';
import { and, eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { AdminRole } from '../src/database/enums.js';
import { admin, account as user } from '../src/database/schema.js';
import { ADMIN_SESSION_COOKIE } from '../src/admin/admin-session';
import { BusinessCode } from '../src/common/business-code';
import { createTestApp } from './support/app';
import { truncateTablesForTest } from './support/truncate';

/**
 * AdminBootstrapService e2e — boots the REAL AppModule against a real Postgres and asserts the
 * OnApplicationBootstrap hook self-seeds the bootstrap admin exactly as production boots. This is the
 * end-to-end anchor for the wiring the unit spec (admin-bootstrap.service.spec.ts) mocks: Nest DI
 * resolves the provider, the lifecycle hook fires on listen, argon2 hashes against the live DB, and the
 * admin/login endpoint accepts the seeded password.
 *
 * Three branches:
 *   1. admin_bootstrap_password file set + no admin → creates Account(account=admin) + Profile + Admin(SUPER_ADMIN, enabled),
 *      and the password logs in via HTTP admin/login (argon2 round-trip through the real row);
 *   2. admin_bootstrap_password file unset + no admin → the app STILL boots, no admin is created (no weak
 *      default), and login is rejected;
 *   3. idempotent → a second boot with the admin already present creates no duplicate.
 */
const BOOT_PWD = 'bootstrap-e2e-password';

/** Standalone client for pre-boot cleanup (the fork DB persists across runs; truncate before each case so
 *  every boot starts from an empty Account/Profile tables — CASCADE reaches Admin / tokens / audit logs). */
let cleanup: Pool;

beforeAll(async () => {
  cleanup = new Pool(readDatabaseOptions());
});

afterAll(async () => {
  await cleanup.end();
});

beforeEach(async () => {
  await truncateTablesForTest(
    cleanup,
    'TRUNCATE TABLE "Account", "Profile" RESTART IDENTITY CASCADE',
  );
});

/** Boot a fresh AppModule+Fastify app (OnApplicationBootstrap fires during listen). */
function bootApp() {
  return createTestApp();
}

describe('AdminBootstrapService (e2e — app self-seeds the bootstrap admin on boot)', () => {
  it('creates account=admin (SUPER_ADMIN, enabled) when admin_bootstrap_password file is set', async () => {
    writeFileSync(dataDirectory('admin_bootstrap_password'), BOOT_PWD, {
      mode: 0o600,
    });
    const { app, database } = await bootApp();
    try {
      const rows = await database.db
        .select({
          account: user.account,
          role: admin.role,
          enabled: admin.enabled,
        })
        .from(user)
        .innerJoin(admin, eq(admin.userId, user.id))
        .where(and(eq(user.account, 'admin'), eq(user.namespaceId, 0)));
      expect(rows).toHaveLength(1);
      expect(rows[0].account).toBe('admin');
      expect(rows[0].role).toBe(AdminRole.SUPER_ADMIN);
      expect(rows[0].enabled).toBe(true);

      // The seeded password logs in through the real HTTP endpoint — argon2.verify against the live row.
      const login = await request(app.getHttpServer())
        .post('/api/v1/admin/login')
        .send({ account: 'admin', password: BOOT_PWD });
      expect(login.status).toBe(200);
      expect(login.body.code).toBe(BusinessCode.OK);
      // The session is delivered via the httpOnly admin_session cookie, not a response-body token.
      expect(login.body.data?.authenticated).toBe(true);
      expect(String(login.headers['set-cookie'])).toContain(
        ADMIN_SESSION_COOKIE,
      );
    } finally {
      await app.close();
    }
  });

  it('boots fine and creates NO admin when admin_bootstrap_password file is unset (no weak default)', async () => {
    rmSync(dataDirectory('admin_bootstrap_password'), { force: true });
    const { app, database } = await bootApp();
    try {
      const [bootstrapUser] = await database.db
        .select({ id: user.id })
        .from(user)
        .where(and(eq(user.account, 'admin'), eq(user.namespaceId, 0)))
        .limit(1);
      expect(bootstrapUser).toBeUndefined();

      const login = await request(app.getHttpServer())
        .post('/api/v1/admin/login')
        .send({ account: 'admin', password: 'anything' });
      expect(login.body.code).not.toBe(BusinessCode.OK); // INVALID_CREDENTIALS — no admin row to verify against
    } finally {
      await app.close();
    }
  });

  it('is idempotent — a second boot with the admin present creates no duplicate', async () => {
    writeFileSync(dataDirectory('admin_bootstrap_password'), BOOT_PWD, {
      mode: 0o600,
    });

    const first = await bootApp();
    const [firstCount] = await first.database.db
      .select({ count: sql<number>`count(*)::int` })
      .from(user)
      .where(and(eq(user.account, 'admin'), eq(user.namespaceId, 0)));
    await first.app.close();
    expect(firstCount.count).toBe(1);

    // Second boot: the bootstrap finds account=admin already present and must skip (no duplicate row/admin).
    const second = await bootApp();
    try {
      const [userCount] = await second.database.db
        .select({ count: sql<number>`count(*)::int` })
        .from(user)
        .where(and(eq(user.account, 'admin'), eq(user.namespaceId, 0)));
      const [adminCount] = await second.database.db
        .select({ count: sql<number>`count(*)::int` })
        .from(admin);
      expect(userCount.count).toBe(1);
      expect(adminCount.count).toBe(1);
    } finally {
      await second.app.close();
    }
  });
});
