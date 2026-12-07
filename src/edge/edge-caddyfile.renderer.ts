import type { EdgeConfig, EdgeDnsProvider } from './edge-config.types.js';

export interface RenderEdgeCaddyfileOptions {
  config: EdgeConfig;
  identityDomain: string | null;
  dnsCredentials: {
    provider: EdgeDnsProvider;
    values: Record<string, string>;
  } | null;
  adminSocketPath: string;
  backendUpstream: string;
}

const PRIVATE_SOURCES =
  '10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.1 ::1 fc00::/7 fe80::/10';

function renderSiteHandlers(
  upstream: string,
  config: EdgeConfig,
  identityDomain: string | null,
): string {
  // A route preserves denial ordering ahead of path-specific handlers and SPA
  // rewrites; Caddy's normal directive sorting would move those handlers first.
  const lines = ['  route {'];
  if (config.mode !== 'bootstrap') {
    const hosts = [
      ...new Set([identityDomain, config.webDomain, config.lanDomain]),
    ].filter((host): host is string => Boolean(host));
    if (hosts.length) {
      lines.push(
        `    @unknown_host not host ${hosts.join(' ')}`,
        '    respond @unknown_host 404',
      );
    }
    if (
      identityDomain &&
      config.webDomain &&
      config.webDomain.toLowerCase() !== identityDomain.toLowerCase()
    ) {
      lines.push(
        '    @identity_application {',
        `      host ${identityDomain}`,
        '      not path /somfp /somfp/*',
        '    }',
        '    respond @identity_application 404',
        '    @application_federation {',
        `      not host ${identityDomain}`,
        '      path /somfp /somfp/*',
        '    }',
        '    respond @application_federation 404',
      );
    }
  }
  if (config.adminLanOnly) {
    lines.push(
      '    @admin_denied {',
      '      path /admin /admin/* /api/v1/admin /api/v1/admin/* /api/admin /api/admin/*',
    );
    if (config.mode !== 'behind-proxy') {
      // Only the immediate peer is authoritative. Forwarded headers are attacker
      // controlled. SNAT/userland proxies must enforce the same policy upstream.
      lines.push(`      not remote_ip ${PRIVATE_SOURCES}`);
    }
    // Behind a proxy even a private peer says nothing about the client's source.
    // Without a configured trusted-proxy contract, LAN-only admin fails closed.
    lines.push('    }', '    respond @admin_denied 403');
  }
  lines.push(
    '    redir /admin /admin/ 308',
    '    handle_path /admin/* {',
    '      root * /app/public/admin',
    '      try_files {path} /index.html',
    '      file_server',
    '    }',
    '    @backend path /api/* /somfp /somfp/* /uploads/*',
    '    handle @backend {',
    `      reverse_proxy ${upstream}`,
    '    }',
    '    handle {',
    '      root * /app/public/web',
    '      try_files {path} /index.html',
    '      file_server',
    '    }',
    '  }',
  );
  return lines.join('\n');
}

/**
 * Renders a complete Caddyfile for runtime loading via Caddy's Admin API.
 * Always enables the Unix-socket admin endpoint and disables config
 * persistence so plaintext DNS credentials live only in Caddy's memory.
 * Caddy's certificates and keys share the app data mount across all profiles.
 */
export function renderEdgeCaddyfile(opts: RenderEdgeCaddyfileOptions): string {
  const { config, identityDomain, dnsCredentials } = opts;
  const adminSocket = opts.adminSocketPath;
  const upstream = opts.backendUpstream;

  const globalLines: string[] = [
    `  admin unix/${adminSocket}`,
    '  persist_config off',
    '  storage file_system {',
    '    root /app/data/caddy',
    '  }',
  ];
  if (config.tls.acmeEmail) {
    globalLines.push(`  email ${config.tls.acmeEmail}`);
  }
  if (config.mode === 'behind-proxy') {
    globalLines.push('  auto_https off');
  }
  if (config.mode === 'bootstrap' || config.mode === 'single-port') {
    globalLines.push('  auto_https disable_redirects');
  }

  const blocks: string[] = [`{\n${globalLines.join('\n')}\n}`];

  if (config.mode === 'bootstrap') {
    const bindLine =
      config.bootstrapAccess === 'loopback' ? '  bind 127.0.0.1 ::1\n' : '';
    blocks.push(
      `https://:${config.bootstrapPort} {\n` +
        bindLine +
        '  tls /app/data/bootstrap-tls/cert.pem /app/data/bootstrap-tls/key.pem\n' +
        `${renderSiteHandlers(upstream, config, identityDomain)}\n` +
        '}',
    );
    return `${blocks.join('\n\n')}\n`;
  }

  if (config.mode === 'behind-proxy') {
    const port = config.httpsPort;
    blocks.push(
      `http://:${port} {\n` +
        `${renderSiteHandlers(upstream, config, identityDomain)}\n` +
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

  // Exact identity and application names both need certificates: federation uses
  // identity SNI even when DNS/SRV delegates the connection to the web endpoint.
  const hosts = [
    ...new Set(
      [identityDomain, primaryHost, config.lanDomain]
        .filter((host): host is string => Boolean(host))
        .map((host) => host.toLowerCase()),
    ),
  ];
  const siteAddresses = hosts.map(
    (host) => `https://${host}:${config.httpsPort}`,
  );
  const tlsBlock = renderTlsDirective(config, dnsCredentials);
  blocks.push(
    `${siteAddresses.join(', ')} {\n` +
      `${tlsBlock}\n` +
      `${renderSiteHandlers(upstream, config, identityDomain)}\n` +
      '}',
  );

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
      const region = values.region
        ? `\n      region ${caddyQuote(values.region)}`
        : '';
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
    throw new Error(
      `Missing required DNS credential '${field}' for ${provider}`,
    );
  }
  return val;
}

function caddyQuote(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}
