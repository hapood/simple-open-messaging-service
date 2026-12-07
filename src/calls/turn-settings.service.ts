import { HttpStatus, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { BusinessCode } from '../common/business-code.js';
import { BusinessException } from '../common/business.exception.js';
import type {
  Database,
  DatabaseTransaction,
} from '../database/database.service.js';
import { DatabaseService } from '../database/database.service.js';
import {
  getEncryptedSecret,
  putEncryptedSecret,
} from '../common/settings-secret/encrypted-secret.store.js';
import {
  defaultTurnConfig,
  parseTurnConfig,
  type TurnConfig,
} from './turn-config.js';
import { buildIceServers } from './turn-credentials.js';

export const TURN_CONFIG_SECRET_KEY = 'calls:turn-config';

export type TurnConfigUpdate = Omit<TurnConfig, 'restSecret'> & {
  /** Omitted preserves the current secret; null explicitly clears it. */
  restSecret?: string | null;
};
export type TurnConfigDescriptor = Omit<TurnConfig, 'restSecret'> & {
  secretConfigured: boolean;
};

function descriptor(config: TurnConfig): TurnConfigDescriptor {
  return {
    stunUrls: config.stunUrls,
    turnUrls: config.turnUrls,
    ttlSeconds: config.ttlSeconds,
    secretConfigured: config.restSecret !== null,
  };
}

/** One encrypted row keeps relay URLs, secret and TTL consistent during updates.
 * Existing EncryptedSecret storage requires no schema or plaintext-secret migration. */
@Injectable()
export class TurnSettingsService {
  constructor(private readonly database: DatabaseService) {}

  async getConfig(): Promise<TurnConfig> {
    return this.readConfig(this.database.db);
  }

  private async readConfig(
    db: Database | DatabaseTransaction,
  ): Promise<TurnConfig> {
    const raw = await getEncryptedSecret(db, TURN_CONFIG_SECRET_KEY);
    if (raw === null) return defaultTurnConfig();
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      // JSON parser errors can contain fragments of the decrypted secret.
      throw new Error('Invalid persisted TURN configuration');
    }
    return parseTurnConfig(decoded);
  }

  async getDescriptor(): Promise<TurnConfigDescriptor> {
    return descriptor(await this.getConfig());
  }

  async setConfig(config: TurnConfig): Promise<void> {
    await this.updateConfig(config);
  }

  async updateConfig(update: TurnConfigUpdate): Promise<TurnConfigDescriptor> {
    return this.database.db.transaction(async (tx) => {
      // Serialize secret-preserving updates, including the first insert (no row to lock yet).
      // Readers remain ordinary MVCC reads; the lock is scoped to this calls setting only.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${TURN_CONFIG_SECRET_KEY}, 0))`,
      );
      const restSecret =
        update.restSecret === undefined
          ? (await this.readConfig(tx)).restSecret
          : update.restSecret;
      let validated: TurnConfig;
      try {
        validated = parseTurnConfig({ ...update, restSecret });
      } catch (error) {
        // The domain parser uses fixed messages and never includes supplied secret values.
        throw new BusinessException(
          BusinessCode.VALIDATION_FAILED,
          error instanceof Error ? error.message : 'Invalid TURN configuration',
          HttpStatus.BAD_REQUEST,
        );
      }
      await putEncryptedSecret(
        tx,
        TURN_CONFIG_SECRET_KEY,
        JSON.stringify(validated),
      );
      return descriptor(validated);
    });
  }

  async iceServers(userId: number) {
    return buildIceServers(await this.getConfig(), userId);
  }
}
