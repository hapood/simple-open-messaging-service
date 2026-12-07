import { eq } from 'drizzle-orm';
import type {
  Database,
  DatabaseTransaction,
} from '../database/database.service.js';
import { systemSetting } from '../database/schema.js';
import {
  deleteEncryptedSecret,
  getEncryptedSecret,
  putEncryptedSecret,
} from '../common/settings-secret/encrypted-secret.store.js';
import {
  createDefaultEdgeConfig,
  type EdgeConfig,
  type EdgeDnsCredentialsSummary,
  type EdgeDnsProvider,
  type EdgePendingApply,
} from './edge-config.types.js';

export const EDGE_CONFIG_SETTING_KEY = 'edge.config';
export const EDGE_LAST_KNOWN_GOOD_SETTING_KEY = 'edge.last_known_good';
export const EDGE_PENDING_APPLY_SETTING_KEY = 'edge.pending_apply';
export const EDGE_DNS_CREDENTIALS_SECRET_KEY = 'edge:dns-credentials';

type DatabaseExecutor = Database | DatabaseTransaction;

// Earlier persisted configurations omitted inactive TLS options. Resolve that
// storage representation once, rather than propagating undefined to consumers.
type StoredEdgeConfig = Omit<EdgeConfig, 'tls' | 'updatedAt'> & {
  updatedAt: unknown;
  tls: Pick<EdgeConfig['tls'], 'mode'> &
    Partial<Omit<EdgeConfig['tls'], 'mode'>>;
};
type StoredPendingApply = Omit<
  EdgePendingApply,
  'config' | 'previousConfig' | 'createdAt' | 'deadlineAt'
> & {
  config: StoredEdgeConfig;
  previousConfig: StoredEdgeConfig;
  createdAt: unknown;
  deadlineAt: unknown;
};

function resolveStoredTimestamp(value: unknown): number {
  // Only the former ISO serialization is accepted as a legacy representation.
  // Never replace corrupt timestamps with the current time or a fresh deadline.
  const timestamp = typeof value === 'string' ? Date.parse(value) : value;
  if (
    typeof timestamp !== 'number' ||
    !Number.isSafeInteger(timestamp) ||
    Math.abs(timestamp) > 8_640_000_000_000_000 ||
    (typeof value === 'string' && new Date(timestamp).toISOString() !== value)
  ) {
    throw new Error('Invalid stored edge timestamp');
  }
  return timestamp;
}

function resolveStoredConfig(config: StoredEdgeConfig): EdgeConfig {
  return {
    ...config,
    updatedAt: resolveStoredTimestamp(config.updatedAt),
    tls: {
      ...config.tls,
      acmeEmail: config.tls.acmeEmail ?? null,
      dnsProvider: config.tls.dnsProvider ?? null,
    },
  };
}

export interface StoredDnsCredentials {
  provider: EdgeDnsProvider;
  values: Record<string, string>;
}

async function readJsonSetting<T>(
  db: DatabaseExecutor,
  key: string,
): Promise<T | null> {
  const row = await db.query.systemSetting.findFirst({
    where: eq(systemSetting.key, key),
    columns: { value: true },
  });
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

async function writeJsonSetting(
  db: DatabaseExecutor,
  key: string,
  value: unknown,
): Promise<void> {
  const serialized = JSON.stringify(value);
  const now = new Date();
  await db
    .insert(systemSetting)
    .values({ key, value: serialized, updatedAt: now })
    .onConflictDoUpdate({
      target: systemSetting.key,
      set: { value: serialized, updatedAt: now },
    });
}

async function deleteSetting(db: DatabaseExecutor, key: string): Promise<void> {
  await db.delete(systemSetting).where(eq(systemSetting.key, key));
}

export async function loadEdgeConfig(
  db: DatabaseExecutor,
): Promise<EdgeConfig> {
  const stored = await readJsonSetting<StoredEdgeConfig>(
    db,
    EDGE_CONFIG_SETTING_KEY,
  );
  return stored ? resolveStoredConfig(stored) : createDefaultEdgeConfig();
}

export async function saveEdgeConfig(
  db: DatabaseExecutor,
  config: EdgeConfig,
): Promise<void> {
  await writeJsonSetting(db, EDGE_CONFIG_SETTING_KEY, config);
}

export async function loadLastKnownGoodEdgeConfig(
  db: DatabaseExecutor,
): Promise<EdgeConfig | null> {
  const stored = await readJsonSetting<StoredEdgeConfig>(
    db,
    EDGE_LAST_KNOWN_GOOD_SETTING_KEY,
  );
  return stored ? resolveStoredConfig(stored) : null;
}

export async function saveLastKnownGoodEdgeConfig(
  db: DatabaseExecutor,
  config: EdgeConfig,
): Promise<void> {
  await writeJsonSetting(db, EDGE_LAST_KNOWN_GOOD_SETTING_KEY, config);
}

export async function loadPendingEdgeApply(
  db: DatabaseExecutor,
): Promise<EdgePendingApply | null> {
  const stored = await readJsonSetting<StoredPendingApply>(
    db,
    EDGE_PENDING_APPLY_SETTING_KEY,
  );
  return stored
    ? {
        ...stored,
        createdAt: resolveStoredTimestamp(stored.createdAt),
        deadlineAt: resolveStoredTimestamp(stored.deadlineAt),
        config: resolveStoredConfig(stored.config),
        previousConfig: resolveStoredConfig(stored.previousConfig),
      }
    : null;
}

export async function savePendingEdgeApply(
  db: DatabaseExecutor,
  pending: EdgePendingApply,
): Promise<void> {
  await writeJsonSetting(db, EDGE_PENDING_APPLY_SETTING_KEY, pending);
}

export async function clearPendingEdgeApply(
  db: DatabaseExecutor,
): Promise<void> {
  await deleteSetting(db, EDGE_PENDING_APPLY_SETTING_KEY);
}

export async function saveEdgeDnsCredentials(
  db: DatabaseExecutor,
  provider: EdgeDnsProvider,
  values: Record<string, string>,
): Promise<void> {
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) {
    const trimmed = v.trim();
    if (trimmed) cleaned[k] = trimmed;
  }
  const payload: StoredDnsCredentials = { provider, values: cleaned };
  await putEncryptedSecret(
    db,
    EDGE_DNS_CREDENTIALS_SECRET_KEY,
    JSON.stringify(payload),
  );
}

export async function loadEdgeDnsCredentials(
  db: DatabaseExecutor,
): Promise<StoredDnsCredentials | null> {
  const raw = await getEncryptedSecret(db, EDGE_DNS_CREDENTIALS_SECRET_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredDnsCredentials;
    if (!parsed || typeof parsed.provider !== 'string' || !parsed.values) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

// Candidate secrets remain separate from confirmed credentials until confirmation.
// The apply identifier prevents a later operation from adopting another candidate.
export async function savePendingEdgeDnsCredentials(
  db: DatabaseExecutor,
  applyId: string,
  credentials: StoredDnsCredentials | null,
): Promise<void> {
  await putEncryptedSecret(
    db,
    `edge:pending-dns:${applyId}`,
    JSON.stringify(credentials),
  );
}

export async function loadPendingEdgeDnsCredentials(
  db: DatabaseExecutor,
  applyId: string,
): Promise<StoredDnsCredentials | null> {
  const raw = await getEncryptedSecret(db, `edge:pending-dns:${applyId}`);
  if (raw === null) throw new Error('Pending edge credentials are missing');
  return JSON.parse(raw) as StoredDnsCredentials | null;
}

export async function clearPendingEdgeDnsCredentials(
  db: DatabaseExecutor,
  applyId: string,
): Promise<void> {
  await deleteEncryptedSecret(db, `edge:pending-dns:${applyId}`);
}

export async function clearEdgeDnsCredentials(
  db: DatabaseExecutor,
): Promise<void> {
  await deleteEncryptedSecret(db, EDGE_DNS_CREDENTIALS_SECRET_KEY);
}

export async function getEdgeDnsCredentialsSummary(
  db: DatabaseExecutor,
): Promise<EdgeDnsCredentialsSummary> {
  const creds = await loadEdgeDnsCredentials(db);
  if (!creds) {
    return { configured: false, provider: null, fields: [] };
  }
  const fields = Object.keys(creds.values).sort();
  return {
    configured: fields.length > 0,
    provider: creds.provider,
    fields,
  };
}
