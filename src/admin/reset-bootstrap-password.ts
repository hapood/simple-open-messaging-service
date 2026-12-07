import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '../database/database.service.js';
import { account, admin, adminSession } from '../database/schema.js';

/** Operator recovery invalidates existing console sessions in the same commit. */
export async function resetBootstrapPassword(
  db: Database,
  passwordHash: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    // Match session issuance's Account -> Admin lock order. A login that verified
    // the old password must revalidate its authentication state after this commit.
    const [owner] = await tx
      .select({ id: account.id })
      .from(account)
      .where(and(eq(account.account, 'admin'), eq(account.namespaceId, 0)))
      .for('no key update');
    if (!owner) throw new Error('admin account was not found');
    const [profile] = await tx
      .select({ id: admin.id })
      .from(admin)
      .where(eq(admin.userId, owner.id))
      .for('no key update');
    if (!profile) throw new Error('admin profile was not found');
    await tx
      .update(account)
      .set({
        hashPwd: passwordHash,
        mustChangePassword: true,
        updatedAt: new Date(),
      })
      .where(eq(account.id, owner.id));
    await tx
      .update(adminSession)
      .set({ revokedAt: new Date(), revokeReason: 'password_reset' })
      .where(
        and(
          eq(adminSession.adminId, profile.id),
          isNull(adminSession.revokedAt),
        ),
      );
  });
}
