import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { DatabaseService } from '../src/database/database.service';
import { sessionToken, account as user } from '../src/database/schema';
import { OtpLoginService } from '../src/auth/otp-login.service';
import { BusinessCode } from '../src/common/business-code';
import { RateLimitModeService } from '../src/rate-limit/rate-limit-mode.service';
import { createTestApp } from './support/app';
import { truncateTablesForTest } from './support/truncate';

/**
 * OTP-login e2e — the admin-issued one-time-code login path, exercised through the real HTTP surface
 * (ThrottleGuard + SessionAuthGuard + the global filter) + argon2 + PostgreSQL. The issued session's lifetime
 * follows the `client` claim (default 'app' → permanent trusted; 'web' → 14-day sliding).
 *
 * Seeding is DIRECT: in the admin-provisioned model self-registration is closed AND an OTP account carries
 * no password, so POST /user/register is neither available nor correct for these fixtures. The user is
 * inserted via Drizzle and the code is minted through OtpLoginService directly (admin auth is a separate
 * concern); what is under test is the /auth/otp/login endpoint and the multi-session coexistence rule.
 */
describe('OTP login e2e', () => {
  let app: NestFastifyApplication;
  let database: DatabaseService;
  let otp: OtpLoginService;

  beforeAll(async () => {
    // This suite exercises the OTP state machine, not throttling. Its many
    // intentional attempts share supertest's loopback IP and would otherwise
    // consume one production-sized bucket across independent test cases.
    const defaults = new RateLimitModeService();
    const disabledConfiguration = defaults.monitoringConfig().map((policy) => ({
      ...policy,
      mode: 'disabled' as const,
    }));
    const disabledRateLimits = {
      monitoringConfig: () => disabledConfiguration,
      forPolicy: (name: string) => {
        const policy = disabledConfiguration.find(
          (item) => item.policy === name,
        );
        if (!policy)
          throw new Error(`unknown authentication rate-limit policy: ${name}`);
        return {
          mode: policy.mode,
          ...Object.fromEntries(
            policy.buckets.map(({ name, ...bucket }) => [name, bucket]),
          ),
        };
      },
    };
    ({ app, database } = await createTestApp((builder) => {
      builder
        .overrideProvider(RateLimitModeService)
        .useValue(disabledRateLimits);
    }));
    otp = app.get(OtpLoginService);
  });

  beforeEach(async () => {
    // CASCADE on User also clears SessionToken + LoginCode (both FK→User). All three are listed so a stray
    // row can't leak between tests even if an on-delete weren't CASCADE.
    await truncateTablesForTest(
      database.pool,
      'TRUNCATE TABLE "LoginCode", "SessionToken", "Account", "GroupAccount", "Profile", "MessageThread" RESTART IDENTITY CASCADE',
    );
  });

  afterAll(async () => {
    await app.close();
  });

  /** Seed a passwordless (OTP-only) account; return its id. */
  async function seedOtpAccount(account: string): Promise<number> {
    const [u] = await database.db
      .insert(user)
      .values({
        account,
        namespaceId: 0,
        updatedAt: new Date(),
      })
      .returning({ id: user.id });
    return u.id;
  }

  /** True iff the token reaches an authenticated route (code 0). */
  async function guardedOk(token: string): Promise<boolean> {
    const r = await request(app.getHttpServer())
      .post('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${token}`);
    return r.body.code === 0;
  }

  it.each([false, true])(
    'returns canonical OTP identity (mustChangePassword=%s) and an authenticated session',
    async (mustChangePassword) => {
      const userId = await seedOtpAccount('otphappy');
      await database.db
        .update(user)
        .set({ mustChangePassword })
        .where(eq(user.id, userId));
      const { code } = await otp.issueCode(userId, userId); // issuedBy is a plain audit Int (no FK)

      const login = await request(app.getHttpServer())
        .post('/api/v1/auth/otp/login')
        .send({ account: 'OTPHAPPY', code });
      expect(login.body.code).toBe(0);
      expect(login.body.data.account).toEqual({
        userId,
        account: 'otphappy',
        namespaceId: 0,
      });
      expect(login.body.data.mustChangePassword).toBe(
        mustChangePassword ? true : undefined,
      );
      const token: string = login.body.data.session_token;
      expect(token).toBeTruthy();

      if (!mustChangePassword) expect(await guardedOk(token)).toBe(true);
    },
  );

  it('a second OTP login leaves the prior app session intact (multiple trusted devices coexist)', async () => {
    const userId = await seedOtpAccount('otpreplace');

    const codeA = (await otp.issueCode(userId, userId)).code;
    const loginA = await request(app.getHttpServer())
      .post('/api/v1/auth/otp/login')
      .send({ account: 'otpreplace', code: codeA });
    const tokenA: string = loginA.body.data.session_token;
    expect(await guardedOk(tokenA)).toBe(true); // A works before the second login (populates its KV cache)

    const codeB = (await otp.issueCode(userId, userId)).code;
    const loginB = await request(app.getHttpServer())
      .post('/api/v1/auth/otp/login')
      .send({ account: 'otpreplace', code: codeB });
    expect(loginB.body.code).toBe(0);
    const tokenB: string = loginB.body.data.session_token;

    // The one-app-session rule was removed: A is NOT revoked by the second login — both trusted app
    // sessions coexist, each independently revocable from the device list.
    expect(await guardedOk(tokenA)).toBe(true);
    expect(await guardedOk(tokenB)).toBe(true);

    // No session is stamped with the now-removed replacement reason.
    const [replaced] = await database.db
      .select()
      .from(sessionToken)
      .where(
        and(
          eq(sessionToken.userId, userId),
          eq(sessionToken.revokeReason, 'app_session_replaced'),
        ),
      )
      .limit(1);
    expect(replaced).toBeUndefined();
  });

  it('rejects a wrong code with the precise OTP_INVALID business code', async () => {
    const userId = await seedOtpAccount('otpwrong');
    await otp.issueCode(userId, userId);
    const r = await request(app.getHttpServer())
      .post('/api/v1/auth/otp/login')
      .send({ account: 'otpwrong', code: '000000' }); // well-formed 6 digits, wrong
    expect(r.body.code).toBe(BusinessCode.OTP_INVALID);
  });

  it("a 'web' client gets a sliding session with its platform recorded", async () => {
    const userId = await seedOtpAccount('otpweb');
    const { code } = await otp.issueCode(userId, userId);

    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/otp/login')
      .send({ account: 'otpweb', code, client: 'web' });
    expect(login.body.code).toBe(0);
    const token: string = login.body.data.session_token;
    expect(await guardedOk(token)).toBe(true);

    // Client kind is metadata only; every issued session has a sliding expiry.
    const [row] = await database.db
      .select({
        client: sessionToken.client,
        expiresAt: sessionToken.expiresAt,
      })
      .from(sessionToken)
      .where(eq(sessionToken.userId, userId))
      .limit(1);
    expect(row).toMatchObject({ client: 'web' });
    expect(row!.expiresAt).not.toBeNull();
  });
});
