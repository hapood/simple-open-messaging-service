import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  parseEdgeConfig,
  renderCaddyfile,
  renderInsecureCaddyfile,
} from './caddyfile-renderer.js';
import { type Publication } from './publication.js';

/**
 * Write the Caddyfile for a serving publication and reload Caddy when the
 * process owns a Caddyfile path. Without CADDYFILE there is no edge process
 * to reload; the caller still records `serving`.
 */
export function applyEdge(
  env: NodeJS.ProcessEnv,
  publication: Extract<Publication, { phase: 'serving' }>,
): { ok: true } | { ok: false; reason: string } {
  const caddyfile = env.CADDYFILE;
  if (!caddyfile) return { ok: true };
  const tlsMode = publication.mode === 'port443' ? 'standard' : 'single-port';
  const edgeEnv: NodeJS.ProcessEnv = {
    ...env,
    SOMS_DOMAIN: publication.domain,
    SOMS_TLS_MODE: tlsMode,
    SOMS_EDGE_PORT: String(publication.port === 443 ? 7667 : publication.port),
  };
  let rendered: string;
  try {
    rendered = renderCaddyfile(parseEdgeConfig(edgeEnv));
  } catch (error) {
    rendered = renderInsecureCaddyfile(env);
    writeCaddyfile(caddyfile, rendered);
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
  writeCaddyfile(caddyfile, rendered);
  const reload = spawnSync(
    'caddy',
    ['reload', '--config', caddyfile, '--adapter', 'caddyfile'],
    { encoding: 'utf8' },
  );
  if (reload.status !== 0) {
    return {
      ok: false,
      reason: (reload.stderr || reload.stdout || 'caddy reload failed').trim(),
    };
  }
  return { ok: true };
}

function writeCaddyfile(path: string, rendered: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, rendered, { mode: 0o600 });
}
