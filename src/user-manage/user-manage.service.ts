import { groupStateSql } from '../group/shared/group-state.js';
import { accountProfileFields } from '../user/account-profile.js';
import { Injectable, Optional } from '@nestjs/common';
import { DeploymentIdentityService } from '../deployment-identity/deployment-identity.service.js';
import {
  and,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  sql,
} from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import {
  account,
  admin,
  sessionToken,
  account as user,
} from '../database/schema.js';
import { AuthService } from '../auth/auth.service.js';
import { UserService } from '../user/user.service.js';
import { BusinessCode } from '../common/business-code.js';
import { BusinessException } from '../common/business.exception.js';
import { randomInt } from 'node:crypto';
import { UserQuotaService } from '../quota/user-quota.service.js';
import { rawDate } from '../database/raw-result.js';
import { lockOrdinaryAccount } from '../user/account-management-policy.js';
import { SessionTokenService } from '../auth/session-token.service.js';
import { EventEmitter2 } from '@nestjs/event-emitter';
@Injectable()
export class UserManageService {
  constructor(
    private database: DatabaseService,
    private auth: AuthService,
    private userService: UserService,
    private userQuotaService: UserQuotaService,
    private readonly sessions: SessionTokenService,
    private readonly events: EventEmitter2,
    @Optional()
    private readonly deploymentIdentity?: DeploymentIdentityService,
  ) {}

  /** 360° view of one user: profile + group memberships + active sessions + push devices.
   *  One round-trip via Promise.all. Returns null when the user does not exist. */
  async getUserDetail(id: number) {
    const localAccount = await this.database.db.query.account.findFirst({
      where: eq(account.id, id),
      columns: { id: true, disabledAt: true },
    });
    if (!localAccount) return null;
    const profile = await this.userService.findUniqueUser({ id });
    if (!profile) return null;
    const [groups, sessions, pushTokens] = await Promise.all([
      this.database.db
        .execute<{
          threadId: number;
          role: 'OWNER' | 'ADMIN' | 'MEMBER';
          joinedAt: string;
          groupAccount: string;
          groupName: string;
        }>(
          sql`
          SELECT thread.id AS "threadId", latest.body ->> 'role' AS role,
            latest."createdAt" AS "joinedAt", group_profile.account AS "groupAccount",
            group_profile.name AS "groupName"
          FROM "MessageThread" thread
          JOIN ${groupStateSql} group_profile ON group_profile.id = thread.id
          JOIN LATERAL (
            SELECT member_fact.operation, member_fact.body, member_fact."createdAt"
            FROM "GroupMetaMemberFeed" member_fact
            WHERE member_fact."threadId" = group_profile.id
              AND member_fact.body ->> 'account' = (SELECT account FROM "Account" WHERE id = ${id})
              AND member_fact.body -> 'namespaceId' = to_jsonb(0)
            ORDER BY member_fact."feedId" DESC
            LIMIT 1
          ) latest ON latest.operation = 'MEMBER_UPSERT'
          JOIN "AccountThreadState" account_state
            ON account_state."accountId" = ${id}
           AND account_state."threadId" = thread.id
          WHERE thread.type = 'GROUP'
          ORDER BY latest."createdAt" DESC
        `,
        )
        .then((result) =>
          result.rows.map(({ groupAccount, groupName, ...row }) => ({
            ...row,
            joinedAt: rawDate(row.joinedAt, 'joinedAt'),
            leftAt: null,
            thread: { group: { account: groupAccount, name: groupName } },
          })),
        ),
      this.auth.listActiveSessions(id, null),
      this.database.db
        .select({
          id: sessionToken.id,
          platform: sessionToken.pushPlatform,
          deviceId: sessionToken.pushDeviceId,
          lastSeenAt: sessionToken.pushRegisteredAt,
        })
        .from(sessionToken)
        .where(
          and(eq(sessionToken.userId, id), isNotNull(sessionToken.pushToken)),
        )
        .orderBy(desc(sessionToken.pushRegisteredAt)),
    ]);
    const operator = await this.database.db.query.admin.findFirst({
      where: eq(admin.userId, id),
      columns: {
        role: true,
        enabled: true,
        twoFactorEnabled: true,
        lastLoginAt: true,
      },
    });
    return {
      user: {
        ...profile,
        adminRole: operator?.role ?? null,
        adminEnabled: operator?.enabled ?? null,
        adminTwoFactorEnabled: operator?.twoFactorEnabled ?? null,
        adminLastLoginAt: operator?.lastLoginAt ?? null,
        isDeleted: localAccount.disabledAt !== null,
      },
      groups,
      sessions,
      pushTokens,
    };
  }

  // ── Admin user-management operations ────────────────────────────────────────
  // Moved here from AdminController so the controller stays a pure HTTP adapter. Each mutator runs
  // through the same path its single-user endpoint did: disable force-logs-out, generate-initial-password
  // revokes all sessions, etc. Services take primitives/local option types (never admin DTOs) to keep
  // the user-manage layer free of an admin dependency; the controller translates the DTO.

  /** Paginated, searchable local-person user list. Federated user stubs and groups belong to their
   *  respective administration surfaces and must never receive local-account actions. Every listed
   *  user is local (namespaceId 0), so the home domain is not repeated per row — the console reads it
   *  once from the /admin/me chrome payload (KeypairService identity snapshot). Omits hashPwd. */
  async listUsers(opts: { skip?: number; take?: number; search?: string }) {
    const where = and(
      eq(user.namespaceId, 0),
      opts.search ? ilike(user.account, `%${opts.search}%`) : undefined,
    );
    const [list, total] = await Promise.all([
      this.database.db
        .select({
          id: user.id,
          adminRole: admin.role,
          adminId: admin.id,
          adminEnabled: admin.enabled,
          adminTwoFactorEnabled: admin.twoFactorEnabled,
          account: user.account,
          name: accountProfileFields(user).name,
          avatar: accountProfileFields(user).avatar,
          bio: accountProfileFields(user).bio,
          namespaceId: user.namespaceId,
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
          isDeleted: sql<boolean>`${account.disabledAt} IS NOT NULL`,
          profileRev: user.defaultProfileRev,
          stateFeedEndId: account.clientStateFeedEndId,
          mustChangePassword: account.mustChangePassword,
        })
        .from(user)
        .leftJoin(admin, eq(admin.userId, user.id))
        .where(where)
        .orderBy(desc(user.createdAt))
        .offset(opts.skip ?? 0)
        .limit(opts.take ?? 20),
      this.database.db
        .select({ value: count() })
        .from(user)
        .where(where)
        .then(([row]) => row.value),
    ]);
    const localIds = list.map((item) => item.id);
    const quotaByUser = await this.userQuotaService.getSummaries(localIds);
    return {
      list: list.map((item) => ({
        ...item,
        quota: quotaByUser.get(item.id) ?? null,
      })),
      total,
    };
  }

  /** Soft-delete + revoke every session token (invalidateAllSessions revokes all SessionToken rows + emits FORCE_LOGOUT). */
  async disableUser(id: number): Promise<void> {
    await this.mutateOrdinaryAccount(
      id,
      { disabledAt: new Date() },
      'admin_disabled',
    );
  }

  async enableUser(id: number): Promise<void> {
    await this.mutateOrdinaryAccount(id, { disabledAt: null });
  }

  /** Force logout every device without changing the account (disable = soft-delete; this does not). */
  async forceLogout(id: number): Promise<void> {
    await this.mutateOrdinaryAccount(id, {}, 'admin_force_logout');
  }

  /** (Re-)initialize a user's INITIAL password: generate a strong random password (reveal-once — the admin
   *  never authors the value), store its hash, set mustChangePassword so the user is FORCED to set their own
   *  on first login, and revoke every active session. This is the ONLY way a password lands on an account:
   *  the admin can never choose or change a user's password, only re-initialize it. Returns the plaintext
   *  exactly once. */
  async generateInitialPassword(id: number): Promise<{ password: string }> {
    await this.assertLocalPerson(id);
    const password = randomInitialPassword();
    const hash = await this.auth.hashPassword(password);
    await this.mutateOrdinaryAccount(
      id,
      { hashPwd: hash, mustChangePassword: true },
      'admin_reinit_password',
    );
    return { password };
  }

  /** Create a local user (admin-provisioned). Delegates to UserService.addUser — the single creation choke
   *  point that normalizes/validates the account grammar + enforces uniqueness. The account is born at
   *  profile rev 0 (no Profile row): the display name is the user's own first profile edit, never
   *  admin-authored. The password is optional: provided → hashed + stored; omitted → the account is
   *  created with NO password (an OTP/QR-only account, bootstrapped by the one-time code the admin
   *  issues next). Whether a password is allowed/required is a loginMethods policy enforced by the
   *  controller; this service persists exactly what it's given. Returns the new {id, account}; throws
   *  ALREADY_EXISTS on a duplicate account. */
  async createUser(params: {
    account: string;
    password?: string;
  }): Promise<{ id: number; account: string }> {
    this.deploymentIdentity?.requireDomain();
    const hashPwd = params.password
      ? await this.auth.hashPassword(params.password)
      : null;
    const res = await this.userService.addUser({
      account: params.account,
      hashPwd,
    });
    // addUser returns {status:2} on a duplicate account (no data) — map to ALREADY_EXISTS. status 0
    // guarantees data is present; the guard also narrows it for the typechecker.
    if (res.status !== 0 || !res.data) {
      throw new BusinessException(
        BusinessCode.ALREADY_EXISTS,
        `account ${params.account} already exists`,
      );
    }
    return res.data;
  }

  /** Apply one action to many users, each via its single-user path. Returns the count processed. */
  async batchUsers(
    ids: number[],
    action: 'disable' | 'enable' | 'force-logout',
  ): Promise<{ affected: number }> {
    for (const id of ids) {
      if (action === 'disable') await this.disableUser(id);
      else if (action === 'enable') await this.enableUser(id);
      else await this.forceLogout(id);
    }
    return { affected: ids.length };
  }

  /** Batch-resolve userId → account for the live-connections backfill (avoids N+1 in the controller). */
  async attachAccounts(userIds: number[]): Promise<Map<number, string>> {
    if (userIds.length === 0) return new Map();
    const users = await this.database.db
      .select({ id: user.id, account: user.account })
      .from(user)
      .where(inArray(user.id, userIds));
    return new Map(users.map((u) => [u.id, u.account]));
  }

  private async mutateOrdinaryAccount(
    id: number,
    data: Partial<typeof account.$inferInsert>,
    revokeReason?: string,
  ): Promise<void> {
    const hashes = await this.database.db.transaction(async (tx) => {
      await lockOrdinaryAccount(tx, id);
      await tx
        .update(account)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(account.id, id));
      return revokeReason
        ? this.sessions.revokeAllInTransaction(tx, id, revokeReason)
        : [];
    });
    await this.sessions.clearRevokedCache(hashes);
    if (revokeReason)
      this.events.emit('auth.sessions-invalidated', {
        userId: id,
        reason: revokeReason,
      });
  }

  private async assertLocalPerson(id: number): Promise<void> {
    const target = await this.database.db
      .select({ id: account.id })
      .from(account)
      .where(and(eq(user.id, id), eq(user.namespaceId, 0)))
      .limit(1);
    if (target.length === 0) {
      throw new BusinessException(
        BusinessCode.NOT_FOUND,
        'local user not found',
      );
    }
  }
}

/** 12-char [A-Za-z0-9] password (~71 bits) — typeable, matches RegisterDto's allowed-character class.
 *  Used only by {@link UserManageService.generateInitialPassword}. */
function randomInitialPassword(): string {
  const CHARS =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 12; i++) s += CHARS[randomInt(0, CHARS.length)];
  return s;
}
