import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import ipaddr from 'ipaddr.js';
import { dataDirectory } from './data-directory.js';

/** Non-secret, deployment-local settings. Credentials belong in dedicated secret files. */
export interface StartupConfig {
  mode: 'production' | 'development' | 'test';
  listener: {
    port: number;
    socketPath: string | null;
    tlsCert: string | null;
    tlsKey: string | null;
    trustedProxyCidrs: string[];
  };
  database: {
    host: string;
    port: number;
    name: string;
    user: string;
    tls: boolean;
    caFile: string | null;
    poolMax: number;
    connectRetries: number;
    connectBaseDelayMs: number;
    connectMaxDelayMs: number;
    waitTimeoutSec: number;
  };
  logging: {
    maxSizeBytes: number;
    retentionDays: number;
    ringBufferSize: number;
    historyScanBytes: number;
    query: boolean;
  };
  diagnostics: { executionSampleRate: number };
  durableTask: { maxConcurrency: number };
  federation: {
    allowInsecureHttp: boolean;
    rootKeyLifetimeMs: number;
    signingKeyLifetimeMs: number;
    clockSkewBudgetMs: number;
    successorPrepublicationMs: number;
    predecessorRetentionMs: number;
    keyRefreshPollMs: number;
    forwardedResourcePolicy: 'trust' | 'rebuild';
    additionalCaFile: string | null;
  };
  swaggerEnabled: boolean;
  runtime: 'standalone' | 'docker';
  push: { httpsProxy: string | null };
}

type Parser<T> = (value: unknown, path: string) => T;

function invalid(path: string, requirement: string): never {
  // Do not echo supplied values: a misplaced secret must not reach startup logs.
  throw new Error(`Invalid startup configuration: ${path} ${requirement}`);
}

function object<T>(schema: { [K in keyof T]: Parser<T[K]> }): Parser<T> {
  return (input, path) => {
    const value = input === undefined ? {} : input;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return invalid(path, 'must be an object');
    }
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (!Object.hasOwn(schema, key)) invalid(path, 'contains an unknown key');
    }
    const result = {} as T;
    for (const key of Object.keys(schema) as (keyof T & string)[]) {
      result[key] = schema[key](record[key], `${path}.${key}`);
    }
    return result;
  };
}

function integer(
  fallback: number,
  min = 1,
  max = Number.MAX_SAFE_INTEGER,
): Parser<number> {
  return (value = fallback, path) => {
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < min ||
      value > max
    ) {
      return invalid(path, `must be an integer from ${min} to ${max}`);
    }
    return value;
  };
}

function databaseIdentifier(fallback: string): Parser<string> {
  return (value = fallback, path) => {
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value !== value.trim() ||
      /[\u0000-\u001f\u007f]/.test(value)
    ) {
      return invalid(
        path,
        'must be nonempty text without surrounding whitespace or control characters',
      );
    }
    return value;
  };
}

function boolean(fallback: boolean): Parser<boolean> {
  return (value = fallback, path) => {
    if (typeof value !== 'boolean') return invalid(path, 'must be a boolean');
    return value;
  };
}

function choice<T extends string>(
  fallback: T,
  choices: readonly T[],
): Parser<T> {
  return (value = fallback, path) => {
    if (typeof value !== 'string' || !choices.includes(value as T)) {
      return invalid(path, `must be one of ${choices.join(', ')}`);
    }
    return value as T;
  };
}

const nullablePath: Parser<string | null> = (value = null, path) => {
  if (value === null) return null;
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim() ||
    value.includes('\0')
  ) {
    return invalid(path, 'must be a nonempty file path or null');
  }
  return value;
};

const timerMax = 2_147_483_647;
const parseConfig = object<StartupConfig>({
  mode: choice('production', ['production', 'development', 'test']),
  listener: object({
    port: integer(3000, 1, 65535),
    socketPath: (value, path) => {
      const result = nullablePath(value, path);
      if (
        result !== null &&
        (!isAbsolute(result) ||
          Buffer.byteLength(result) > 100 ||
          /\s/.test(result))
      ) {
        return invalid(
          path,
          'must be an absolute Unix socket path of at most 100 bytes without whitespace',
        );
      }
      return result;
    },
    tlsCert: nullablePath,
    tlsKey: nullablePath,
    trustedProxyCidrs: (value = [], path) => {
      if (!Array.isArray(value))
        return invalid(path, 'must be an array of CIDRs');
      return value.map((cidr: unknown) => {
        if (typeof cidr !== 'string' || cidr !== cidr.trim())
          return invalid(path, 'must contain valid CIDRs');
        try {
          ipaddr.parseCIDR(cidr);
        } catch {
          return invalid(path, 'must contain valid CIDRs');
        }
        return cidr;
      });
    },
  }),
  database: object({
    host: (value = '127.0.0.1', path) => {
      if (typeof value !== 'string' || !value || value !== value.trim()) {
        return invalid(path, 'must be a hostname or IP address');
      }
      if (
        !ipaddr.isValid(value) &&
        !/^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(value)
      ) {
        return invalid(path, 'must be a hostname or IP address');
      }
      return value;
    },
    port: integer(5432, 1, 65535),
    name: databaseIdentifier('soms'),
    user: databaseIdentifier('soms'),
    tls: boolean(false),
    caFile: nullablePath,
    poolMax: integer(10, 1, timerMax),
    connectRetries: integer(5, 1, timerMax),
    connectBaseDelayMs: integer(500, 1, timerMax),
    connectMaxDelayMs: integer(5000, 1, timerMax),
    waitTimeoutSec: integer(60, 1, Math.floor(timerMax / 1000)),
  }),
  logging: object({
    maxSizeBytes: integer(52_428_800),
    retentionDays: integer(7),
    ringBufferSize: integer(2000, 1, timerMax),
    historyScanBytes: integer(67_108_864),
    query: boolean(false),
  }),
  diagnostics: object({
    executionSampleRate: (value = 0, path) => {
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < 0 ||
        value > 1
      ) {
        return invalid(path, 'must be a number from 0 to 1');
      }
      return value;
    },
  }),
  durableTask: object({ maxConcurrency: integer(8, 1, timerMax) }),
  federation: object({
    allowInsecureHttp: boolean(false),
    rootKeyLifetimeMs: integer(3650 * 24 * 3_600_000),
    signingKeyLifetimeMs: integer(30 * 24 * 3_600_000),
    clockSkewBudgetMs: integer(10 * 60_000),
    successorPrepublicationMs: integer(24 * 3_600_000),
    predecessorRetentionMs: integer(24 * 3_600_000),
    keyRefreshPollMs: integer(60_000, 1000, timerMax),
    forwardedResourcePolicy: choice('trust', ['trust', 'rebuild']),
    additionalCaFile: nullablePath,
  }),
  swaggerEnabled: boolean(false),
  runtime: choice('standalone', ['standalone', 'docker']),
  push: object({
    httpsProxy: (value = null, path) => {
      if (value === null) return null;
      if (typeof value !== 'string')
        return invalid(path, 'must be an HTTP(S) proxy URL or null');
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        return invalid(path, 'must be an HTTP(S) proxy URL or null');
      }
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        !url.hostname ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== '/'
      ) {
        return invalid(
          path,
          'must be an HTTP(S) proxy origin without credentials',
        );
      }
      return value;
    },
  }),
});

/** Validate the complete document before any caller can use a partial configuration. */
export function parseStartupConfig(value: unknown): StartupConfig {
  const config = parseConfig(value, 'startup');
  const { listener, database, federation } = config;
  if ((listener.tlsCert === null) !== (listener.tlsKey === null)) {
    invalid(
      'startup.listener',
      'tlsCert and tlsKey must be configured together',
    );
  }
  if (listener.socketPath !== null && listener.tlsCert !== null) {
    invalid(
      'startup.listener',
      'Unix backend sockets require plaintext HTTP behind Caddy',
    );
  }
  if (database.caFile !== null && !database.tls) {
    invalid('startup.database.caFile', 'requires database.tls');
  }
  if (database.connectMaxDelayMs < database.connectBaseDelayMs) {
    invalid(
      'startup.database.connectMaxDelayMs',
      'must be at least connectBaseDelayMs',
    );
  }
  if (config.mode === 'production' && federation.allowInsecureHttp) {
    invalid(
      'startup.federation.allowInsecureHttp',
      'is forbidden in production mode',
    );
  }
  if (federation.successorPrepublicationMs < federation.clockSkewBudgetMs) {
    invalid(
      'startup.federation.successorPrepublicationMs',
      'must be at least clockSkewBudgetMs',
    );
  }
  if (federation.predecessorRetentionMs < federation.clockSkewBudgetMs) {
    invalid(
      'startup.federation.predecessorRetentionMs',
      'must be at least clockSkewBudgetMs',
    );
  }
  if (
    federation.signingKeyLifetimeMs <=
    federation.successorPrepublicationMs +
      federation.predecessorRetentionMs +
      federation.clockSkewBudgetMs
  ) {
    invalid(
      'startup.federation.signingKeyLifetimeMs',
      'must exceed prepublication + retention + clock-skew budget',
    );
  }
  return config;
}

/** Uncached so independent instances and tests never inherit another working directory's state. */
export function readStartupConfig(): StartupConfig {
  let text: string;
  try {
    text = readFileSync(dataDirectory('startup.json'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return parseStartupConfig({});
    throw new Error('Cannot read data/startup.json');
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON in data/startup.json');
  }
  return parseStartupConfig(value);
}
