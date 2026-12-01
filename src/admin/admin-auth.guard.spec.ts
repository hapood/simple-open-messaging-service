import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { BusinessCode } from '../common/business-code.js';
import { BusinessException } from '../common/business.exception.js';
import { IS_MUST_CHANGE_PASSWORD_ESCAPE_HATCH } from '../common/public.decorator.js';
import { AdminRole } from '../database/enums.js';
import { AdminAuthGuard } from './admin-auth.guard.js';
import { ADMIN_SESSION_COOKIE } from './admin-session.js';
import type { AdminAuthService } from './admin-auth.service.js';

function makeContext(cookieToken?: string) {
  const request: Record<string, unknown> = {
    cookies: cookieToken ? { [ADMIN_SESSION_COOKIE]: cookieToken } : {},
    ip: '127.0.0.1',
  };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
  return { context, request };
}

describe('AdminAuthGuard', () => {
  it('rejects missing cookie with UnauthorizedException', async () => {
    const auth = { validateAdminSession: vi.fn() } as unknown as AdminAuthService;
    const reflector = { getAllAndOverride: vi.fn() } as unknown as Reflector;
    const guard = new AdminAuthGuard(auth, reflector);
    const { context } = makeContext();

    await expect(guard.canActivate(context)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('allows normal authenticated admin sessions', async () => {
    const principal = {
      userId: 1,
      adminId: 10,
      role: AdminRole.SUPER_ADMIN,
      sessionId: 100,
      mustChangePassword: false,
    };
    const auth = {
      validateAdminSession: vi.fn().mockResolvedValue(principal),
    } as unknown as AdminAuthService;
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(false),
    } as unknown as Reflector;
    const guard = new AdminAuthGuard(auth, reflector);
    const { context, request } = makeContext('valid-token');

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.user).toEqual(principal);
  });

  it('blocks non-escape-hatch routes when mustChangePassword is true', async () => {
    const principal = {
      userId: 1,
      adminId: 10,
      role: AdminRole.SUPER_ADMIN,
      sessionId: 100,
      mustChangePassword: true,
    };
    const auth = {
      validateAdminSession: vi.fn().mockResolvedValue(principal),
    } as unknown as AdminAuthService;
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(false),
    } as unknown as Reflector;
    const guard = new AdminAuthGuard(auth, reflector);
    const { context } = makeContext('bootstrap-token');

    try {
      await guard.canActivate(context);
      expect.unreachable('expected MUST_CHANGE_PASSWORD');
    } catch (err) {
      expect(err).toBeInstanceOf(BusinessException);
      expect((err as BusinessException).bizCode).toBe(
        BusinessCode.MUST_CHANGE_PASSWORD,
      );
    }
  });

  it('allows escape-hatch routes when mustChangePassword is true', async () => {
    const principal = {
      userId: 1,
      adminId: 10,
      role: AdminRole.SUPER_ADMIN,
      sessionId: 100,
      mustChangePassword: true,
    };
    const auth = {
      validateAdminSession: vi.fn().mockResolvedValue(principal),
    } as unknown as AdminAuthService;
    const reflector = {
      getAllAndOverride: vi
        .fn()
        .mockImplementation((key: string) =>
          key === IS_MUST_CHANGE_PASSWORD_ESCAPE_HATCH ? true : undefined,
        ),
    } as unknown as Reflector;
    const guard = new AdminAuthGuard(auth, reflector);
    const { context } = makeContext('bootstrap-token');

    await expect(guard.canActivate(context)).resolves.toBe(true);
  });
});
