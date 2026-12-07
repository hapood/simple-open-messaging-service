import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import {
  ExecutionContext,
  RequestMethod,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AdminSettingsController } from './admin-settings.controller.js';
import { TurnSettingsDto } from './admin-settings.dto.js';
import { AdminAuthGuard } from './admin-auth.guard.js';
import { AdminRolesGuard } from './admin-roles.guard.js';
import { ADMIN_ROLES_KEY } from './admin-roles.decorator.js';
import { ADMIN_AUDIT_KEY } from './audit.decorator.js';
import { AdminRole } from '../database/enums.js';
import { BusinessCode } from '../common/business-code.js';
import { collectAuditData } from './audit-actions.js';

vi.mock('../auth/jwt-secret.js', () => ({
  resolveFileSecret: () => 'isolated-admin-turn-test-secret',
  reportGeneratedSecrets: () => {},
}));
vi.mock('../common/startup-config.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../common/startup-config.js')>();
  return { ...actual, readStartupConfig: () => actual.parseStartupConfig({}) };
});

const fields = {
  stunUrls: ['stun:relay.example:3478'],
  turnUrls: ['turns:relay.example:5349?transport=tcp'],
  ttlSeconds: 3600,
};
const validate = (value: unknown) =>
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }).transform(value, { type: 'body', metatype: TurnSettingsDto });

describe('admin TURN settings', () => {
  it.each([
    ['getTurnSettings', 'admin/settings/turn'],
    ['setTurnSettings', 'admin/settings/turn/set'],
  ] as const)(
    'protects %s with authentication and SUPER_ADMIN authorization',
    (method, path) => {
      const handler = AdminSettingsController.prototype[method];
      expect(Reflect.getMetadata('path', handler)).toBe(path);
      expect(Reflect.getMetadata('method', handler)).toBe(RequestMethod.POST);
      expect(Reflect.getMetadata('__guards__', handler)).toEqual([
        AdminAuthGuard,
        AdminRolesGuard,
      ]);
      expect(Reflect.getMetadata(ADMIN_ROLES_KEY, handler)).toEqual([
        AdminRole.SUPER_ADMIN,
      ]);
      const guard = new AdminRolesGuard(new Reflector());
      for (const role of [
        undefined,
        AdminRole.VIEWER,
        AdminRole.ADMIN,
        AdminRole.SUPER_ADMIN,
      ]) {
        const context = {
          getHandler: () => handler,
          getClass: () => AdminSettingsController,
          switchToHttp: () => ({
            getRequest: () => ({ user: role ? { role } : undefined }),
          }),
        } as unknown as ExecutionContext;
        if (role === AdminRole.SUPER_ADMIN)
          expect(guard.canActivate(context)).toBe(true);
        else {
          try {
            guard.canActivate(context);
            throw new Error('unauthorized role was accepted');
          } catch (error) {
            expect(error).toMatchObject({ bizCode: BusinessCode.FORBIDDEN });
          }
        }
      }
    },
  );

  it('audits mutation metadata but never captures the secret or arbitrary URL input', () => {
    expect(
      Reflect.getMetadata(
        ADMIN_AUDIT_KEY,
        AdminSettingsController.prototype.setTurnSettings,
      ),
    ).toMatchObject({ action: 'settings.turn.save' });
    expect(
      collectAuditData('settings.turn.save', {
        ...fields,
        restSecret: 'never-log-this',
        arbitrary: 'private',
      }),
    ).toEqual({ ttlSeconds: 3600 });
  });

  it('delegates reads and updates to the calls owner and returns only the public descriptor', async () => {
    const descriptor = { ...fields, secretConfigured: true };
    const turn = {
      getDescriptor: vi.fn(async () => descriptor),
      updateConfig: vi.fn(async (_value: TurnSettingsDto) => descriptor),
    };
    const controller = new AdminSettingsController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      turn as never,
    );
    expect(await controller.getTurnSettings()).toEqual(descriptor);
    expect(
      await controller.setTurnSettings({ ...fields, restSecret: 'secret' }),
    ).toEqual(descriptor);
    expect(turn.updateConfig).toHaveBeenCalledWith({
      ...fields,
      restSecret: 'secret',
    });
  });

  it('preserves omission versus explicit null through DTO transformation', async () => {
    expect((await validate(fields)).restSecret).toBeUndefined();
    expect(
      (await validate({ ...fields, turnUrls: [], restSecret: null }))
        .restSecret,
    ).toBeNull();
    expect(
      (await validate({ ...fields, restSecret: 'replacement' })).restSecret,
    ).toBe('replacement');
  });

  it.each([
    {},
    { ...fields, stunUrls: null },
    { ...fields, turnUrls: 'turn:relay.example' },
    { ...fields, stunUrls: ['https://relay.example'] },
    { ...fields, turnUrls: [42] },
    { ...fields, turnUrls: ['turn:bad host'] },
    { ...fields, ttlSeconds: 0 },
    { ...fields, ttlSeconds: 1.5 },
    { ...fields, ttlSeconds: '600' },
    { ...fields, ttlSeconds: Number.MAX_SAFE_INTEGER + 1 },
    { ...fields, restSecret: '' },
    { ...fields, restSecret: '   ' },
    { ...fields, restSecret: 42 },
    { ...fields, unknown: true },
  ])('rejects invalid request shape %j', async (value) => {
    await expect(validate(value)).rejects.toThrow();
  });
});
