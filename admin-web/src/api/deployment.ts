import { request } from './client';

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

export interface EdgePendingApplyView {
  applyId: string;
  config: EdgeConfig;
  previousConfig: EdgeConfig;
  createdAt: number;
  deadlineAt: number;
}

export interface EdgeApplyResponse extends EdgePendingApplyView {
  confirmToken: string;
}

export interface DeploymentStatusResponse {
  identity: {
    bound: boolean;
    domain: string | null;
  };
  edge: {
    config: EdgeConfig;
    lastKnownGood: EdgeConfig | null;
    pendingApply: EdgePendingApplyView | null;
    dnsCredentials: {
      configured: boolean;
      provider: EdgeDnsProvider | null;
      fields: string[];
    };
    caddyReachable: boolean;
  };
  federation: {
    available: boolean;
    unbound: boolean;
    domain: string | null;
  };
}

export function getDeploymentStatus(): Promise<DeploymentStatusResponse> {
  return request<DeploymentStatusResponse>('/admin/deployment/status', {});
}

export function bindDeploymentIdentity(body: {
  domain: string;
  force?: boolean;
}): Promise<{ domain: string; previousDomain: string | null }> {
  return request('/admin/deployment/identity/bind', body);
}

export function applyEdgeConfig(body: {
  config: Omit<EdgeConfig, 'updatedAt'>;
  dnsCredentials?: {
    provider: EdgeDnsProvider;
    values: Record<string, string>;
  } | null;
}): Promise<EdgeApplyResponse> {
  return request<EdgeApplyResponse>('/admin/deployment/edge/apply', body);
}

export function confirmEdgeApply(body: {
  applyId: string;
  confirmToken: string;
}): Promise<EdgeConfig> {
  return request<EdgeConfig>('/admin/deployment/edge/confirm', body);
}

export function rollbackEdgeConfig(): Promise<EdgeConfig> {
  return request<EdgeConfig>('/admin/deployment/edge/rollback', {});
}

export interface PreflightDnsDomainResult {
  domain: string;
  a: string[];
  aaaa: string[];
  cname: string[];
}

export interface PreflightDnsSrvRecord {
  host: string;
  port: number;
  priority: number;
  weight: number;
}

export interface PreflightDnsResponse {
  domains: PreflightDnsDomainResult[];
  srv: {
    query: string;
    records: PreflightDnsSrvRecord[];
  } | null;
}

export function preflightDeploymentDns(body: {
  domains: string[];
  identityDomain?: string;
}): Promise<PreflightDnsResponse> {
  return request<PreflightDnsResponse>('/admin/deployment/preflight-dns', body);
}
