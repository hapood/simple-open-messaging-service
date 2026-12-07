/** Calls-owned settings, stored together as one encrypted database value. */
export interface TurnConfig {
  stunUrls: string[];
  turnUrls: string[];
  restSecret: string | null;
  ttlSeconds: number;
}

export const DEFAULT_TURN_TTL_SECONDS = 3600;

export function defaultTurnConfig(): TurnConfig {
  return {
    stunUrls: [],
    turnUrls: [],
    restSecret: null,
    ttlSeconds: DEFAULT_TURN_TTL_SECONDS,
  };
}

/** Reject corrupt or partial persisted settings rather than silently disabling a relay. */
export function parseTurnConfig(value: unknown): TurnConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid TURN configuration');
  }
  const input = value as Record<string, unknown>;
  const urls = (value: unknown, pattern: RegExp): string[] => {
    if (
      !Array.isArray(value) ||
      !value.every((url) => typeof url === 'string' && pattern.test(url))
    ) {
      throw new Error('Invalid ICE server URLs');
    }
    return [...value] as string[];
  };
  const stunUrls = urls(input.stunUrls, /^stuns?:[^\s]+$/);
  const turnUrls = urls(input.turnUrls, /^turns?:[^\s]+$/);
  if (
    input.restSecret !== null &&
    (typeof input.restSecret !== 'string' || !input.restSecret.trim())
  ) {
    throw new Error('Invalid TURN REST secret');
  }
  const restSecret = input.restSecret as string | null;
  if (turnUrls.length > 0 !== (restSecret !== null)) {
    throw new Error(
      'TURN URLs and REST secret must both be set, or both unset',
    );
  }
  if (
    typeof input.ttlSeconds !== 'number' ||
    !Number.isSafeInteger(input.ttlSeconds) ||
    input.ttlSeconds <= 0
  ) {
    throw new Error('TURN credential TTL must be a positive integer');
  }
  return { stunUrls, turnUrls, restSecret, ttlSeconds: input.ttlSeconds };
}
