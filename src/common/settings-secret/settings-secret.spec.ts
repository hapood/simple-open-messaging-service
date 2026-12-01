import { describe, expect, it } from 'vitest';
import {
  SettingsSecretError,
  decryptSettingValue,
  deriveSettingsKey,
  encryptSettingValue,
  isEncryptedSettingEnvelope,
} from './settings-secret.js';

describe('settings-secret', () => {
  const primaryKey = deriveSettingsKey('test-master-key-material-1');
  const secondaryKey = deriveSettingsKey('test-master-key-material-2');

  it('encrypts and decrypts plaintext with AAD binding', () => {
    const plaintext = JSON.stringify({ apiToken: 'cf-secret-token-123' });
    const envelope = encryptSettingValue(plaintext, 'edge:config', primaryKey);

    expect(isEncryptedSettingEnvelope(envelope)).toBe(true);
    expect(envelope.v).toBe(1);
    expect(envelope.kid).toBe(primaryKey.kid);

    const decrypted = decryptSettingValue(envelope, 'edge:config', primaryKey);
    expect(decrypted).toBe(plaintext);
  });

  it('supports empty string and unicode payloads', () => {
    for (const payload of ['', '密钥-🔑-token']) {
      const envelope = encryptSettingValue(payload, 'edge:config', primaryKey);
      expect(decryptSettingValue(envelope, 'edge:config', primaryKey)).toBe(
        payload,
      );
    }
  });

  it('uses a fresh random IV for each encryption', () => {
    const first = encryptSettingValue('same-secret', 'edge:config', primaryKey);
    const second = encryptSettingValue(
      'same-secret',
      'edge:config',
      primaryKey,
    );

    expect(first.iv).not.toBe(second.iv);
    expect(first.ct).not.toBe(second.ct);
  });

  it('rejects decryption when settingKey (AAD) does not match', () => {
    const envelope = encryptSettingValue(
      'secret-value',
      'edge:config',
      primaryKey,
    );

    expect(() =>
      decryptSettingValue(envelope, 'turn:secret', primaryKey),
    ).toThrow(SettingsSecretError);
    try {
      decryptSettingValue(envelope, 'turn:secret', primaryKey);
    } catch (err) {
      expect(err).toBeInstanceOf(SettingsSecretError);
      expect((err as SettingsSecretError).code).toBe('DECRYPTION_FAILED');
    }
  });

  it('rejects tampered ciphertext or auth tag', () => {
    const envelope = encryptSettingValue(
      'secret-value',
      'edge:config',
      primaryKey,
    );
    const tamperedCt = {
      ...envelope,
      ct: Buffer.from('tampered-bytes').toString('base64url'),
    };
    const tamperedTag = {
      ...envelope,
      tag: Buffer.alloc(16, 0).toString('base64url'),
    };

    expect(() =>
      decryptSettingValue(tamperedCt, 'edge:config', primaryKey),
    ).toThrow(SettingsSecretError);
    expect(() =>
      decryptSettingValue(tamperedTag, 'edge:config', primaryKey),
    ).toThrow(SettingsSecretError);
  });

  it('rejects unknown key id and supports keyring rotation', () => {
    const envelope = encryptSettingValue(
      'rotated-secret',
      'edge:config',
      primaryKey,
    );

    try {
      decryptSettingValue(envelope, 'edge:config', secondaryKey);
      expect.unreachable('expected UNKNOWN_KEY_ID');
    } catch (err) {
      expect(err).toBeInstanceOf(SettingsSecretError);
      expect((err as SettingsSecretError).code).toBe('UNKNOWN_KEY_ID');
    }

    expect(
      decryptSettingValue(envelope, 'edge:config', [secondaryKey, primaryKey]),
    ).toBe('rotated-secret');
  });

  it('rejects malformed envelopes', () => {
    expect(isEncryptedSettingEnvelope(null)).toBe(false);
    expect(isEncryptedSettingEnvelope({})).toBe(false);
    expect(isEncryptedSettingEnvelope({ v: 2, kid: 'a', iv: 'b', ct: 'c', tag: 'd' })).toBe(false);

    try {
      decryptSettingValue({ v: 1, kid: primaryKey.kid, iv: 'short', ct: '', tag: 'short' }, 'edge:config', primaryKey);
      expect.unreachable('expected INVALID_ENVELOPE');
    } catch (err) {
      expect(err).toBeInstanceOf(SettingsSecretError);
      expect((err as SettingsSecretError).code).toBe('INVALID_ENVELOPE');
    }
  });
});
