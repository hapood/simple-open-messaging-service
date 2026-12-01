import { eq, like } from 'drizzle-orm';
import type {
  Database,
  DatabaseTransaction,
} from '../../database/database.service.js';
import { encryptedSecret } from '../../database/schema.js';
import {
  decryptSettingValue,
  encryptSettingValue,
  type SettingsKey,
} from './settings-secret.js';

type DatabaseExecutor = Database | DatabaseTransaction;

export async function putEncryptedSecret(
  db: DatabaseExecutor,
  key: string,
  plaintext: string,
  settingsKey?: SettingsKey,
): Promise<void> {
  const envelope = JSON.stringify(
    encryptSettingValue(plaintext, key, settingsKey),
  );
  const now = new Date();
  await db
    .insert(encryptedSecret)
    .values({
      key,
      envelope,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: encryptedSecret.key,
      set: {
        envelope,
        updatedAt: now,
      },
    });
}

export async function getEncryptedSecret(
  db: DatabaseExecutor,
  key: string,
  keys?: SettingsKey | readonly SettingsKey[],
): Promise<string | null> {
  const row = await db.query.encryptedSecret.findFirst({
    where: eq(encryptedSecret.key, key),
    columns: { envelope: true },
  });
  if (!row) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.envelope);
  } catch {
    throw new Error(`encrypted secret '${key}' is not valid JSON`);
  }
  return decryptSettingValue(parsed, key, keys);
}

export async function getEncryptedSecretsByPrefix(
  db: DatabaseExecutor,
  prefix: string,
  keys?: SettingsKey | readonly SettingsKey[],
): Promise<Map<string, string>> {
  const rows = await db.query.encryptedSecret.findMany({
    where: like(encryptedSecret.key, `${prefix}%`),
    columns: { key: true, envelope: true },
  });
  const result = new Map<string, string>();
  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.envelope);
    } catch {
      throw new Error(`encrypted secret '${row.key}' is not valid JSON`);
    }
    result.set(row.key, decryptSettingValue(parsed, row.key, keys));
  }
  return result;
}

export async function deleteEncryptedSecret(
  db: DatabaseExecutor,
  key: string,
): Promise<void> {
  await db.delete(encryptedSecret).where(eq(encryptedSecret.key, key));
}
