import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { resolveFileSecret } from '../../auth/jwt-secret.js';

const SETTINGS_KEY_FILENAME = 'settings.key';
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;

export interface SettingsKey {
  readonly kid: string;
  readonly key: Buffer;
}

export interface EncryptedSettingEnvelope {
  v: 1;
  kid: string;
  iv: string;
  ct: string;
  tag: string;
}

export type SettingsSecretErrorCode =
  | 'INVALID_ENVELOPE'
  | 'UNKNOWN_KEY_ID'
  | 'DECRYPTION_FAILED';

export class SettingsSecretError extends Error {
  constructor(
    public readonly code: SettingsSecretErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SettingsSecretError';
  }
}

let cachedDefaultKey: SettingsKey | undefined;

/**
 * Derive an AES-256-GCM key and a stable short key identifier from raw secret material.
 * The key identifier is derived from the AES key itself so key rotation can select the
 * matching key without exposing key material.
 */
export function deriveSettingsKey(keyMaterial: string): SettingsKey {
  if (!keyMaterial) {
    throw new SettingsSecretError(
      'INVALID_ENVELOPE',
      'settings key material must not be empty',
    );
  }
  const key = createHash('sha256').update(keyMaterial, 'utf8').digest();
  const kid = createHash('sha256').update(key).digest('hex').slice(0, 16);
  return { kid, key };
}

/**
 * Resolve the process-wide settings encryption key from /app/data/settings.key
 * (generating it on first boot with mode 0600).
 */
export function getDefaultSettingsKey(): SettingsKey {
  if (!cachedDefaultKey) {
    cachedDefaultKey = deriveSettingsKey(
      resolveFileSecret(SETTINGS_KEY_FILENAME),
    );
  }
  return cachedDefaultKey;
}

export function isEncryptedSettingEnvelope(
  value: unknown,
): value is EncryptedSettingEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    candidate.v === 1 &&
    typeof candidate.kid === 'string' &&
    candidate.kid.length > 0 &&
    typeof candidate.iv === 'string' &&
    candidate.iv.length > 0 &&
    typeof candidate.ct === 'string' &&
    typeof candidate.tag === 'string' &&
    candidate.tag.length > 0
  );
}

/**
 * Encrypt a plaintext setting value using AES-256-GCM.
 * The settingKey is bound as additional authenticated data (AAD) so ciphertext
 * cannot be transplanted across SystemSetting rows.
 */
export function encryptSettingValue(
  plaintext: string,
  settingKey: string,
  key: SettingsKey = getDefaultSettingsKey(),
): EncryptedSettingEnvelope {
  if (!settingKey) {
    throw new SettingsSecretError(
      'INVALID_ENVELOPE',
      'settingKey must not be empty',
    );
  }
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(ALGORITHM, key.key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  cipher.setAAD(Buffer.from(settingKey, 'utf8'));
  const ct = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    kid: key.kid,
    iv: iv.toString('base64url'),
    ct: ct.toString('base64url'),
    tag: tag.toString('base64url'),
  };
}

/**
 * Decrypt an encrypted setting envelope and verify its AAD against settingKey.
 * Accepts either a single key or a keyring for rotation.
 */
export function decryptSettingValue(
  envelope: unknown,
  settingKey: string,
  keys: SettingsKey | readonly SettingsKey[] = getDefaultSettingsKey(),
): string {
  if (!settingKey) {
    throw new SettingsSecretError(
      'INVALID_ENVELOPE',
      'settingKey must not be empty',
    );
  }
  if (!isEncryptedSettingEnvelope(envelope)) {
    throw new SettingsSecretError(
      'INVALID_ENVELOPE',
      'invalid encrypted setting envelope',
    );
  }

  const keyList = Array.isArray(keys) ? keys : [keys];
  const matched = keyList.find((candidate) => candidate.kid === envelope.kid);
  if (!matched) {
    throw new SettingsSecretError(
      'UNKNOWN_KEY_ID',
      `no settings key matches kid '${envelope.kid}'`,
    );
  }

  const iv = Buffer.from(envelope.iv, 'base64url');
  const ct = Buffer.from(envelope.ct, 'base64url');
  const tag = Buffer.from(envelope.tag, 'base64url');
  if (iv.length !== IV_LENGTH_BYTES || tag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new SettingsSecretError(
      'INVALID_ENVELOPE',
      'encrypted setting envelope has invalid iv or tag length',
    );
  }

  try {
    const decipher = createDecipheriv(ALGORITHM, matched.key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    decipher.setAAD(Buffer.from(settingKey, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString(
      'utf8',
    );
  } catch {
    throw new SettingsSecretError(
      'DECRYPTION_FAILED',
      `failed to decrypt setting '${settingKey}'`,
    );
  }
}
