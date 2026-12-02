import { DEFAULT_CADDY_ADMIN_SOCKET } from './caddy-admin.client.js';
import type { EdgeConfig, EdgeDnsProvider } from './edge-config.types.js';

export interface RenderEdgeCaddyfileOptions {
  config: EdgeConfig;
  identityDomain: string | null;
  dnsCredentials?: {
    provider: EdgeDnsProvider;
    values: Record<string, string>;
  } | null;
  adminSocketPath?: string;
  backendUpstream?: string;
}

const DEFAULT_BACKEND_UPSTREAM = '127.0.0.1:3000';

function resolveBackendUpstream(explicit?: string): string {
  if (explicit) return explicit;
  const socket = process.env.SOMS_BACKEND_SOCKET?.trim();
  if (socket) return `unix/${socket}`;
  const port = process.env.PORT?.trim() || '3000';
  return `127.0.0.1:${port}` || DEFAULT_BACKEND_UPSTREAM;
}

function renderSiteHandlers(upstream: string, blockAdmin: boolean): string {
  const adminBlock = blockAdmin
    ? '  @admin path /admin /admin/* /api/admin /api/admin/*\n  respond @admin 403\n'
    : '  handle_path /admin* {\n    root * /app/public/admin\n    try_files {path} /index.html\n    file_server\n  }\n';
  return (
    adminBlock +
    '  handle /api/* {\n' +
    `    reverse_proxy ${upstream}\n` +
    '  }\n' +
    '  handle /somfp/* {\n' +
    `    reverse_proxy ${upstream}\n` +
    '  }\n' +
    '  handle /uploads/* {\n' +
    `    reverse_proxy ${upstream}\n` +
    '  }\n' +
    '  handle {\n' +
    '    root * /app/public/web\n' +
    '    try_files {path} /index.html\n' +
    '    file_server\n' +
    '  }'
  );
}

/**
 * Renders a complete Caddyfile for runtime loading via Caddy's Admin API.
 * Always enables the Unix-socket admin endpoint and disables config
 * persistence so plaintext DNS credentials live only in Caddy's memory.
 */
export function renderEdgeCaddyfile(opts: RenderEdgeCaddyfileOptions): string {
  const { config, identityDomain, dnsCredentials } = opts;
  const adminSocket = opts.adminSocketPath ?? DEFAULT_CADDY_ADMIN_SOCKET;
  const upstream = resolveBackendUpstream(opts.backendUpstream);

  const globalLines: string[] = [
    `  admin unix/${adminSocket}`,
    '  persist_config off',
  ];
  if (config.tls.acmeEmail) {
    globalLines.push(`  email ${config.tls.acmeEmail}`);
  }
  if (config.mode === 'behind-proxy') {
    globalLines.push('  auto_https off');
  }

  const blocks: string[] = [`{\n${globalLines.join('\n')}\n}`];

  if (config.mode === 'bootstrap') {
    const bindLine =
      config.bootstrapAccess === 'loopback' ? '  bind 127.0.0.1 ::1\n' : '';
    blocks.push(
      `https://:${config.bootstrapPort} {\n` +
        bindLine +
        '  tls internal\n' +
        `${renderSiteHandlers(upstream, false)}\n` +
        '}',
    );
    return `${blocks.join('\n\n')}\n`;
  }

  if (config.mode === 'behind-proxy') {
    const port = config.httpsPort || 8080;
    blocks.push(
      `:${port} {\n` +
        `${renderSiteHandlers(upstream, false)}\n` +
        '}',
    );
    return `${blocks.join('\n\n')}\n`;
  }

  const primaryHost = config.webDomain ?? identityDomain;
  if (!primaryHost) {
    throw new Error(
      'Cannot render non-bootstrap Caddyfile without a webDomain or identityDomain',
    );
  }

  const hosts = [primaryHost];
  if (config.lanDomain && config.lanDomain !== primaryHost) {
    hosts.push(config.lanDomain);
  }

  const formatAddr = (host: string) =>
    config.mode === 'single-port' ? `${host}:${config.httpsPort}` : host;

  const tlsBlock = renderTlsDirective(config, dnsCredentials ?? null);

  if (config.adminLanOnly && config.lanDomain && config.lanDomain !== primaryHost) {
    // Public site blocks /admin and /api/admin; LAN site serves everything.
    blocks.push(
      `${formatAddr(primaryHost)} {\n` +
        `${tlsBlock}\n` +
        `${renderSiteHandlers(upstream, true)}\n` +
        '}',
    );
    blocks.push(
      `${formatAddr(config.lanDomain)} {\n` +
        `${tlsBlock}\n` +
        `${renderSiteHandlers(upstream, false)}\n` +
        '}',
    );
  } else {
    const siteAddresses = hosts.map(formatAddr);
    blocks.push(
      `${siteAddresses.join(', ')} {\n` +
        `${tlsBlock}\n` +
        `${renderSiteHandlers(upstream, false)}\n` +
        '}',
    );
  }

  return `${blocks.join('\n\n')}\n`;
}

function renderTlsDirective(
  config: EdgeConfig,
  dnsCredentials: {
    provider: EdgeDnsProvider;
    values: Record<string, string>;
  } | null,
): string {
  if (config.tls.mode === 'internal') {
    return '  tls internal';
  }
  if (config.tls.mode === 'acme-http') {
    return '  # Automatic HTTPS via ACME HTTP-01 / TLS-ALPN-01';
  }

  const provider = config.tls.dnsProvider;
  if (!provider) {
    throw new Error('acme-dns requires tls.dnsProvider');
  }
  const values =
    dnsCredentials && dnsCredentials.provider === provider
      ? dnsCredentials.values
      : {};

  switch (provider) {
    case 'cloudflare': {
      const token = requireCred(values, 'apiToken', provider);
      return `  tls {\n    dns cloudflare ${caddyQuote(token)}\n  }`;
    }
    case 'alidns': {
      const id = requireCred(values, 'accessKeyId', provider);
      const secret = requireCred(values, 'accessKeySecret', provider);
      return (
        '  tls {\n' +
        '    dns alidns {\n' +
        `      access_key_id ${caddyQuote(id)}\n` +
        `      access_key_secret ${caddyQuote(secret)}\n` +
        '    }\n' +
        '  }'
      );
    }
    case 'dnspod': {
      const token = requireCred(values, 'apiToken', provider);
      return `  tls {\n    dns dnspod ${caddyQuote(token)}\n  }`;
    }
    case 'route53': {
      const id = requireCred(values, 'accessKeyId', provider);
      const secret = requireCred(values, 'secretAccessKey', provider);
      const region = values.region ? `\n      region ${caddyQuote(values.region)}` : '';
      return (
        '  tls {\n' +
        '    dns route53 {\n' +
        `      access_key_id ${caddyQuote(id)}\n` +
        `      secret_access_key ${caddyQuote(secret)}${region}\n` +
        '    }\n' +
        '  }'
      );
    }
    case 'duckdns': {
      const token = requireCred(values, 'apiToken', provider);
      return `  tls {\n    dns duckdns ${caddyQuote(token)}\n  }`;
    }
  }
}

function requireCred(
  values: Record<string, string>,
  field: string,
  provider: EdgeDnsProvider,
): string {
  const val = values[field]?.trim();
  if (!val) {
    throw new Error(`Missing required DNS credential '${field}' for ${provider}`);
  }
  return val;
}

function caddyQuote(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}
