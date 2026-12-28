import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { DatabaseService } from '../src/database/database.service.js';
import { sessionToken } from '../src/database/schema.js';
import { BusinessCode } from '../src/common/business-code.js';
import { PushService } from '../src/push/push.service.js';
import { seedUser, seedSession } from './seed.js';
import { createTestApp } from './support/app.js';

describe('Session push registration', () => {
  let app: NestFastifyApplication;
  let database: DatabaseService;
  let push: PushService;
  let userId: number;
  let sessionId: number;
  let credential: string;
  beforeAll(async () => {
    ({ app, database } = await createTestApp());
    push = app.get(PushService);
  });
  beforeEach(async () => {
    userId = (
      await seedUser(
        app,
        `push-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      )
    ).id;
    credential = await seedSession(app, userId, 'web');
    const [row] = await database.db
      .select()
      .from(sessionToken)
      .where(
        eq(
          sessionToken.tokenHash,
          createHash('sha256').update(credential).digest('hex'),
        ),
      );
    sessionId = row.id;
  });
  afterAll(async () => {
    await app.close();
  });

  const dto = (id: number, token: string) => ({
    sessionId: id,
    token,
    platform: 'ANDROID' as const,
  });
  const row = async () =>
    (
      await database.db
        .select()
        .from(sessionToken)
        .where(eq(sessionToken.id, sessionId))
    )[0];

  it('stores the registration on the authenticated session only', async () => {
    await expect(
      push.registerToken(userId, sessionId + 1, dto(sessionId + 1, 'wrong')),
    ).rejects.toThrow();
    expect(
      await push.registerToken(
        userId,
        sessionId,
        dto(sessionId, `token-${sessionId}`),
      ),
    ).toMatchObject({ sessionId });
    expect(await row()).toMatchObject({
      pushToken: `token-${sessionId}`,
      pushPlatform: 'ANDROID',
    });
  });

  it('re-registers over the same session slot (the client is the source of truth)', async () => {
    await push.registerToken(userId, sessionId, dto(sessionId, 'first'));
    await push.registerToken(userId, sessionId, dto(sessionId, 'second'));
    expect(await row()).toMatchObject({
      pushToken: 'second',
      pushPlatform: 'ANDROID',
    });
  });

  it('transfers an installation token to a newer login and blocks the old login from stealing it back', async () => {
    const token = `shared-${sessionId}`;
    await push.registerToken(userId, sessionId, dto(sessionId, token));
    const nextCredential = await seedSession(app, userId, 'web');
    const [next] = await database.db
      .select()
      .from(sessionToken)
      .where(
        eq(
          sessionToken.tokenHash,
          createHash('sha256').update(nextCredential).digest('hex'),
        ),
      );
    await push.registerToken(userId, next.id, dto(next.id, token));
    expect((await row()).pushToken).toBeNull();
    await expect(
      push.registerToken(userId, sessionId, dto(sessionId, token)),
    ).rejects.toMatchObject({ bizCode: BusinessCode.ALREADY_EXISTS });
  });

  it('rejects an HTTP registration for another session', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/devices/register')
      .set('Authorization', `Bearer ${credential}`)
      .send(dto(sessionId + 1, 'other-session-token'));
    expect(response.body.code).toBe(BusinessCode.FORBIDDEN);
    expect((await row()).pushToken).toBeNull();
  });
});
