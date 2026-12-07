import type { IdentityDraft } from '../deployment-identity/deployment-identity.types.js';

export type EdgeMode =
  | 'bootstrap'
  | 'standard'
  | 'single-port'
  | 'behind-proxy';

export type EdgeTlsMode = 'internal' | 'acme-http' | 'acme-dns';

export type EdgeDnsProvider =
  | 'cloudflare'
  | 'alidns'
  | 'dnspod'
  | 'route53'
  | 'duckdns';

export type EdgeBootstrapAccess = 'all' | 'loopback';

export interface EdgeTlsConfig {
  mode: EdgeTlsMode;
  acmeEmail: string | null;
  dnsProvider: EdgeDnsProvider | null;
}

export interface EdgeConfig {
  mode: EdgeMode;
  webDomain: string | null;
  lanDomain: string | null;
  httpsPort: number;
  tls: EdgeTlsConfig;
  clientCerts: boolean;
  adminLanOnly: boolean;
  bootstrapPort: number;
  bootstrapAccess: EdgeBootstrapAccess;
  updatedAt: number;
}

export interface EdgePendingApply {
  applyId: string;
  confirmTokenHash: string;
  phase: 'loading' | 'awaiting-confirmation' | 'rolling-back';
  identityDraft: IdentityDraft | null;
  previousIdentityDomain: string | null;
  config: EdgeConfig;
  previousConfig: EdgeConfig;
  createdAt: number;
  deadlineAt: number;
}

export interface EdgeApplyResult {
  applyId: string;
  confirmToken: string;
  config: EdgeConfig;
  previousConfig: EdgeConfig;
  createdAt: number;
  deadlineAt: number;
}

export interface EdgeDnsCredentialsSummary {
  configured: boolean;
  provider: EdgeDnsProvider | null;
  fields: string[];
}

export const DEFAULT_BOOTSTRAP_PORT = 7667;

export function createDefaultEdgeConfig(now = Date.now()): EdgeConfig {
  return {
    mode: 'bootstrap',
    webDomain: null,
    lanDomain: null,
    httpsPort: DEFAULT_BOOTSTRAP_PORT,
    tls: {
      mode: 'internal',
      acmeEmail: null,
      dnsProvider: null,
    },
    clientCerts: false,
    adminLanOnly: false,
    bootstrapPort: DEFAULT_BOOTSTRAP_PORT,
    bootstrapAccess: 'all',
    updatedAt: now,
  };
}

export const DNS_PROVIDER_REQUIRED_FIELDS: Record<
  EdgeDnsProvider,
  readonly string[]
> = {
  cloudflare: ['apiToken'],
  alidns: ['accessKeyId', 'accessKeySecret'],
  dnspod: ['apiToken'],
  route53: ['accessKeyId', 'secretAccessKey'],
  duckdns: ['apiToken'],
};

const HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function validateEdgeConfig(
  config: EdgeConfig,
  identityDomain: string | null,
): string | null {
  if (
    !Number.isInteger(config.bootstrapPort) ||
    config.bootstrapPort < 1 ||
    config.bootstrapPort > 65535
  ) {
    return 'bootstrapPort must be an integer between 1 and 65535';
  }
  if (
    !Number.isInteger(config.httpsPort) ||
    config.httpsPort < 1 ||
    config.httpsPort > 65535
  ) {
    return 'httpsPort must be an integer between 1 and 65535';
  }
  if (config.webDomain !== null && !HOSTNAME_RE.test(config.webDomain)) {
    return 'webDomain must be a valid hostname';
  }
  if (config.lanDomain !== null && !HOSTNAME_RE.test(config.lanDomain)) {
    return 'lanDomain must be a valid hostname';
  }

  if (config.mode === 'bootstrap') {
    return null;
  }

  const effectiveDomain = config.webDomain ?? identityDomain;
  if (!effectiveDomain) {
    return 'a webDomain or bound identity domain is required outside bootstrap mode';
  }

  if (config.mode === 'standard' && config.httpsPort !== 443) {
    return 'standard mode requires httpsPort 443';
  }

  if (config.mode === 'single-port' && config.tls.mode === 'acme-http') {
    return 'single-port mode cannot use acme-http; use acme-dns or internal';
  }

  if (config.tls.mode === 'acme-dns' && !config.tls.dnsProvider) {
    return 'acme-dns requires a dnsProvider';
  }

  return null;
}
