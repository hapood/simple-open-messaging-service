import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { createHash } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, eq, isNotNull } from 'drizzle-orm';
import { DatabaseService } from '../src/database/database.service';
import { sessionToken, account as user } from '../src/database/schema';
import { BusinessCode } from '../src/common/business-code';
import { PUBLIC_CONFIG } from '../src/config/public-config';
import { seedUser, seedSession } from './seed';
import { createTestApp } from './support/app';
import { truncateTablesForTest } from './support/truncate';

/**
 * Session-management e2e — the device-list / revoke / logout-all surface, exercised through the real HTTP
 * layer + the SessionAuthGuard + the issue-initialized validation cache.
 *
 * The login-method flows themselves (OTP replace, QR two-step) live in otp-login.e2e-spec.ts /
 * qr-login.e2e-spec.ts. This spec seeds sessions DIRECTLY (registration is closed and password login is
 * disabled — loginMethods = ['otp', 'qr']) and pins: the device list + isCurrent flag, single-session revoke +
 * ownership check, logout-all revocation (and the KV-cache-lag reality it depends on), and the two
 * policy gates for self-registration and password login.
 */
describe('Session management + login-policy e2e', () => {
  let app: NestFastifyApplication;
  let database: DatabaseService;

  beforeAll(async () => {
    ({ app, database } = await createTestApp());
  });

  beforeEach(async () => {
    // CASCADE on User also clears SessionToken (FK→User); both listed so a stray session can't leak
    // between tests even if the on-delete weren't CASCADE.
    await truncateTablesForTest(
      database.pool,
      'TRUNCATE TABLE "SessionToken", "Account", "GroupAccount", "Profile", "MessageThread" RESTART IDENTITY CASCADE',
    );
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /auth/sessions lists the device list and flags the requesting session isCurrent', async () => {
    const { id: userId } = await seedUser(app, 'devtest');
    const aSession = await seedSession(app, userId, 'app', { device: 'Pixel' });
    await seedSession(app, userId, 'web', { device: 'Chrome' });

    const list = await request(app.getHttpServer())
      .post('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${aSession}`);
    expect(list.body.code).toBe(0);
    const rows = list.body.data;
    expect(rows).toHaveLength(2);
    const current = rows.find((r: { isCurrent: boolean }) => r.isCurrent);
    expect(current).toBeTruthy();
    expect(current.client).toBe('app'); // the requesting credential's row
    expect(current.device).toBe('Pixel');
    expect(
      rows.filter((r: { isCurrent: boolean }) => r.isCurrent),
    ).toHaveLength(1);
  });

  it('POST /auth/revoke-session revokes the targeted session (it then 401s; others survive)', async () => {
    const { id: userId } = await seedUser(app, 'revbyid');
    const aSession = await seedSession(app, userId, 'app');
    const bSession = await seedSession(app, userId, 'web');
    await request(app.getHttpServer())
      .post('/api/v1/devices/register')
      .set('Authorization', `Bearer ${aSession}`)
      .send({
        token: 'fcm-token-a',
        platform: 'ANDROID',
        pushSubscriptionRev: 1,
        sessionId: (
          await database.db
            .select({ id: sessionToken.id })
            .from(sessionToken)
            .where(
              eq(
                sessionToken.tokenHash,
                createHash('sha256').update(aSession).digest('hex'),
              ),
            )
        )[0].id,
      })
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/devices/register')
      .set('Authorization', `Bearer ${bSession}`)
      .send({
        token: 'fcm-token-b',
        platform: 'ANDROID',
        pushSubscriptionRev: 1,
        sessionId: (
          await database.db
            .select({ id: sessionToken.id })
            .from(sessionToken)
            .where(
              eq(
                sessionToken.tokenHash,
                createHash('sha256').update(bSession).digest('hex'),
              ),
            )
        )[0].id,
      })
      .expect(200);

    // Find B's row id via the list authed as A (B is the non-current row).
    const list = await request(app.getHttpServer())
      .post('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${aSession}`);
    const bRow = list.body.data.find(
      (r: { isCurrent: boolean }) => !r.isCurrent,
    );
    expect(bRow).toBeTruthy();

    const revoke = await request(app.getHttpServer())
      .post('/api/v1/auth/revoke-session')
      .set('Authorization', `Bearer ${aSession}`)
      .send({ id: bRow.id });
    expect(revoke.body.code).toBe(0);

    const registrations = await database.db
      .select({ token: sessionToken.pushToken })
      .from(sessionToken)
      .where(
        and(eq(sessionToken.userId, userId), isNotNull(sessionToken.pushToken)),
      );
    expect(registrations).toEqual([{ token: 'fcm-token-a' }]);

    // B is revoked → 401. revokeById drops its persistent validation entry immediately.
    const afterB = await request(app.getHttpServer())
      .post('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${bSession}`);
    expect(afterB.status).toBe(401);

    // A (the revoker) is unaffected.
    const afterA = await request(app.getHttpServer())
      .post('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${aSession}`);
    expect(afterA.body.code).toBe(0);
  });

  it("POST /auth/revoke-session is a no-op for another user's session id (ownership-checked)", async () => {
    const owner = await seedUser(app, 'owner');
    const intruder = await seedUser(app, 'intruder');
    const ownerSession = await seedSession(app, owner.id, 'app');
    const intruderSession = await seedSession(app, intruder.id, 'app');

    // Owner's row id (intruder cannot see it; model the threat: the id leaks/guessed).
    const ownerList = await request(app.getHttpServer())
      .post('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${ownerSession}`);
    const ownerRowId = ownerList.body.data[0].id;

    // Intruder attempts to revoke owner's session → ownership check rejects it (idempotent no-op).
    const revoke = await request(app.getHttpServer())
      .post('/api/v1/auth/revoke-session')
      .set('Authorization', `Bearer ${intruderSession}`)
      .send({ id: ownerRowId });
    expect(revoke.body.code).toBe(0);

    // Owner's session still works.
    const ownerAfter = await request(app.getHttpServer())
      .post('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${ownerSession}`);
    expect(ownerAfter.body.code).toBe(0);
  });

  it('revokes every cached session on logout-all', async () => {
    const { id: userId } = await seedUser(app, 'revoketest');
    // issue() initializes both validation entries. logout-all must delete both, including tokenB,
    // which is not the credential authorizing the operation.
    const tokenA = await seedSession(app, userId, 'app');
    const tokenB = await seedSession(app, userId, 'app');
    await request(app.getHttpServer())
      .post('/api/v1/devices/register')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        token: 'logout-all-token-a',
        platform: 'ANDROID',
        pushSubscriptionRev: 1,
        sessionId: (
          await database.db
            .select({ id: sessionToken.id })
            .from(sessionToken)
            .where(
              eq(
                sessionToken.tokenHash,
                createHash('sha256').update(tokenA).digest('hex'),
              ),
            )
        )[0].id,
      })
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/devices/register')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        token: 'logout-all-token-b',
        platform: 'ANDROID',
        pushSubscriptionRev: 1,
        sessionId: (
          await database.db
            .select({ id: sessionToken.id })
            .from(sessionToken)
            .where(
              eq(
                sessionToken.tokenHash,
                createHash('sha256').update(tokenB).digest('hex'),
              ),
            )
        )[0].id,
      })
      .expect(200);

    const logoutAll = await request(app.getHttpServer())
      .post('/api/v1/auth/logout-all')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(logoutAll.body.code).toBe(0);

    const registrations = await database.db
      .select({ id: sessionToken.id })
      .from(sessionToken)
      .where(
        and(eq(sessionToken.userId, userId), isNotNull(sessionToken.pushToken)),
      );
    expect(registrations).toEqual([]);

    const guarded = await request(app.getHttpServer())
      .post('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(guarded.status).toBe(401);
  });

  it('rejects self-registration with REGISTRATION_DISABLED (registration is closed)', async () => {
    const r = await request(app.getHttpServer())
      .post('/api/v1/user/register')
      .send({ account: 'shouldnotexist', name: 'X', password: 'Pass1234' });
    expect(r.body.code).toBe(BusinessCode.REGISTRATION_DISABLED);
    // No user was created.
    const [exists] = await database.db
      .select({ id: user.id })
      .from(user)
      .where(and(eq(user.account, 'shouldnotexist'), eq(user.namespaceId, 0)))
      .limit(1);
    expect(exists).toBeUndefined();
  });

  it.each([false, true])(
    'returns canonical password-login identity (mustChangePassword=%s)',
    async (mustChangePassword) => {
      const seeded = await seedUser(app, 'canonicalpw', {
        password: 'Pass1234',
      });
      await database.db
        .update(user)
        .set({ mustChangePassword })
        .where(eq(user.id, seeded.id));
      const method = PUBLIC_CONFIG.loginMethods.find(
        (entry) => entry.key === 'password',
      )!;
      const wasDisabled = method.disabled;
      method.disabled = false;
      try {
        const login = await request(app.getHttpServer())
          .post('/api/v1/auth/login')
          .send({ account: 'CANONICALPW', password: 'Pass1234' });
        expect(login.body.code).toBe(0);
        expect(login.body.data).toEqual({
          session_token: expect.any(String),
          account: {
            userId: seeded.id,
            account: 'canonicalpw',
            namespaceId: 0,
          },
          ...(mustChangePassword ? { mustChangePassword: true } : {}),
        });
        expect(login.headers['set-cookie']).toEqual(
          expect.arrayContaining([
            expect.stringContaining(
              `media_token=${login.body.data.session_token}`,
            ),
          ]),
        );
      } finally {
        method.disabled = wasDisabled;
      }
    },
  );

  it('rejects password login with LOGIN_METHOD_DISABLED when password is not in loginMethods', async () => {
    // Seed a user WITH a password so the only thing that can fail is the methods gate (not PASSWORD_NOT_SET).
    await seedUser(app, 'pwuser', { password: 'Pass1234' });
    const r = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ account: 'pwuser', password: 'Pass1234' });
    expect(r.body.code).toBe(BusinessCode.LOGIN_METHOD_DISABLED);
  });
});
