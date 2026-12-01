import {
  Body,
  Controller,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  MustChangePasswordEscapeHatch,
  Public,
} from '../common/public.decorator.js';
import { Throttle, ThrottleGuard } from '../rate-limit/throttle.guard.js';
import { AdminAuthGuard } from './admin-auth.guard.js';
import { AdminAuthService } from './admin-auth.service.js';
import { AccountSecurityService } from './account-security.service.js';
import {
  AdminChangePasswordDto,
  AdminSetInitialPasswordDto,
  SecurityAssertionDto,
} from './account-security.dto.js';
import { Audit } from './audit.decorator.js';

@Public()
@UseGuards(AdminAuthGuard, ThrottleGuard)
@Throttle('admin.two-factor')
@Controller('admin/account')
export class AccountSecurityController {
  constructor(
    private readonly security: AccountSecurityService,
    private readonly adminAuth: AdminAuthService,
  ) {}
  @Post('current')
  @HttpCode(200)
  current(@Req() req: FastifyRequest) {
    return this.security.current(
      req.user.adminId!,
      req.user.sessionId!,
      req.ip,
    );
  }
  @Post('assertion')
  @HttpCode(200)
  assertion(@Req() req: FastifyRequest, @Body() dto: SecurityAssertionDto) {
    return this.security.beginAssertion(
      req.user.adminId!,
      req.user.sessionId!,
      dto.action,
      dto.password,
      dto.target,
    );
  }
  @Audit('admin.change_password', { targetType: 'admin' })
  @Post('password')
  @HttpCode(200)
  password(@Req() req: FastifyRequest, @Body() dto: AdminChangePasswordDto) {
    return this.security.mutate(
      req.user.adminId!,
      req.user.sessionId!,
      'password',
      dto,
      dto.newPassword,
    );
  }
  @MustChangePasswordEscapeHatch()
  @Audit('admin.set_initial_password', { targetType: 'admin' })
  @Post('set-initial-password')
  @HttpCode(200)
  setInitialPassword(
    @Req() req: FastifyRequest,
    @Body() dto: AdminSetInitialPasswordDto,
  ) {
    return this.adminAuth.setInitialPassword(
      req.user.adminId!,
      req.user.sessionId!,
      dto.newPassword,
    );
  }
}
