import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  EdgeConfigError,
  parseEdgeConfig,
  renderCaddyfile,
  renderInsecureCaddyfile,
} from '../src/edge/caddyfile-renderer.js';

/**
 * Container bootstrap CLI: renders the Caddyfile from the process environment. Invoked by
 * docker/supervisor.sh before the origin and Caddy start. A bad domain, DNS token, or
 * TLS-ALPN-01 / port 443 combination does not stop the container: Caddy comes up on plain
 * HTTP and the log line says why public HTTPS is not ready.
 */
function main(): void {
  const run = process.env.SOMS_RUN_DIR ?? '/tmp/soms';
  const caddyfile = process.env.CADDYFILE ?? `${run}/Caddyfile`;

  let rendered: string;
  let readyLine: string;
  try {
    const config = parseEdgeConfig(process.env);
    rendered = renderCaddyfile(config);
    readyLine = `init: OK — domain=${config.domain} web-domain=${config.webDomain || config.domain} lan-domain=${config.lanDomain || 'none'} mode=${config.tlsMode} cert-mode=${config.certMode} admin=${config.adminAccess}; wrote ${caddyfile}\n`;
  } catch (error) {
    if (!(error instanceof EdgeConfigError)) throw error;
    rendered = renderInsecureCaddyfile(process.env);
    readyLine = `init: INSECURE — ${error.message}; wrote plain HTTP ${caddyfile}\n`;
  }

  process.umask(0o077);
  mkdirSync(run, { recursive: true });
  mkdirSync(dirname(caddyfile), { recursive: true });
  writeFileSync(caddyfile, rendered, { mode: 0o600 });
  process.stderr.write(readyLine);
}

main();
