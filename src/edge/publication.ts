import { isValidSomfpDomain } from '../common/account.js';
import { deriveOrigin } from '../common/origin.js';
import {
  apexOf,
  EdgeConfigError,
  parseEdgeConfig,
  type TlsMode,
} from './caddyfile-renderer.js';

/** Whether this installation advertises a public HTTPS origin. */
export type Publication =
  | { phase: 'unset' }
  | {
      phase: 'serving';
      mode: 'port443' | 'dns';
      domain: string;
      origin: string;
      port: number;
    };

const PUBLICATION_KEY = 'publication';
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export const PUBLICATION_SETTING_KEY = PUBLICATION_KEY;

export function unsetPublication(): Publication {
  return { phase: 'unset' };
}

/** Startup read. A serving row whose domain is not the identity domain is unset. */
export function readPublication(
  raw: string | null | undefined,
  domain: string | null,
): Publication {
  if (!raw || !domain) return { phase: 'unset' };
  try {
    const parsed = JSON.parse(raw) as Publication;
    if (
      parsed?.phase === 'serving' &&
      (parsed.mode === 'port443' || parsed.mode === 'dns') &&
      parsed.domain === domain &&
      typeof parsed.origin === 'string' &&
      typeof parsed.port === 'number'
    ) {
      return parsed;
    }
  } catch {
    return { phase: 'unset' };
  }
  return { phase: 'unset' };
}

export function serializePublication(publication: Publication): string {
  return JSON.stringify(publication);
}

function edgeEnv(env: NodeJS.ProcessEnv, domain: string, tlsMode: TlsMode): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env, SOMS_DOMAIN: domain, SOMS_TLS_MODE: tlsMode };
  const web = env.SOMS_WEB_DOMAIN?.trim();
  const lan = env.SOMS_LAN_DOMAIN?.trim();
  if (web && apexOf(web) !== apexOf(domain)) delete next.SOMS_WEB_DOMAIN;
  if (lan && apexOf(lan) !== apexOf(domain)) delete next.SOMS_LAN_DOMAIN;
  return next;
}

/**
 * The only two HTTPS modes a domain bind may commit.
 * `port443` is TLS-ALPN-01 on 443. `dns` is any other port plus a DNS-01 token.
 */
export function publicationForDomain(
  env: NodeJS.ProcessEnv,
  domain: string,
): Publication {
  if (!isValidSomfpDomain(domain) || IPV4.test(domain) || domain.includes(':')) {
    throw new EdgeConfigError(
      'identity domain must be a DNS name, not an IP address',
    );
  }
  const tlsMode = env.SOMS_TLS_MODE ?? '';
  if (tlsMode === 'standard') {
    parseEdgeConfig(edgeEnv(env, domain, 'standard'));
    return {
      phase: 'serving',
      mode: 'port443',
      domain,
      origin: deriveOrigin(domain, 'standard'),
      port: 443,
    };
  }
  if (tlsMode === 'single-port') {
    const edge = parseEdgeConfig(edgeEnv(env, domain, 'single-port'));
    if (edge.certMode !== 'dns') {
      throw new EdgeConfigError(
        'a non-443 HTTPS port requires DNS-01 (CADDY_DNS_DIRECTIVE and its token)',
      );
    }
    return {
      phase: 'serving',
      mode: 'dns',
      domain,
      origin: deriveOrigin(domain, 'single-port'),
      port: edge.edgePort,
    };
  }
  throw new EdgeConfigError(
    'HTTPS requires SOMS_TLS_MODE=standard (port 443) or single-port with a DNS-01 token',
  );
}
