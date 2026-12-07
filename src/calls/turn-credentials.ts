import { createHmac } from 'node:crypto';
import type { TurnConfig } from './turn-config.js';

/** TURN REST credentials use coturn's shared-secret HMAC-SHA1 convention.
 * The shared secret stays server-side in encrypted database settings. */
interface TurnRestCredential {
  username: string;
  credential: string;
}

/** Mint a time-limited TURN REST credential. `nowSeconds` makes testing deterministic. */
export function mintTurnCredential(
  secret: string,
  userId: number,
  ttlSeconds: number,
  nowSeconds: number,
): TurnRestCredential {
  const expiry = nowSeconds + ttlSeconds;
  const username = `${expiry}:${userId}`;
  const credential = createHmac('sha1', secret)
    .update(username)
    .digest('base64');
  return { username, credential };
}

/** Browser RTCIceServer shape, without DOM-only fields. */
export interface IceServerEntry {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** Assemble ICE servers from validated calls settings; an empty configuration is P2P-only. */
export function buildIceServers(
  config: TurnConfig,
  userId: number,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): { iceServers: IceServerEntry[] } {
  const iceServers: IceServerEntry[] = [];
  if (config.stunUrls.length) {
    iceServers.push({
      urls: config.stunUrls.length === 1 ? config.stunUrls[0] : config.stunUrls,
    });
  }
  if (config.turnUrls.length || config.restSecret) {
    if (!config.turnUrls.length || !config.restSecret) {
      throw new Error(
        'TURN URLs and REST secret must both be set, or both unset',
      );
    }
    iceServers.push({
      urls: config.turnUrls.length === 1 ? config.turnUrls[0] : config.turnUrls,
      ...mintTurnCredential(
        config.restSecret,
        userId,
        config.ttlSeconds,
        nowSeconds,
      ),
    });
  }
  return { iceServers };
}
