import type { EdgeConfig } from './edge-config.types.js';
import { validateEdgeConfig } from './edge-config.types.js';

/** Advertise only confirmed, directly served HTTPS entries with public TLS.
 * Proxy mode lacks an explicit external origin and must not invent one from its listener port.
 */
export function edgeOrigins(config: EdgeConfig, identityDomain: string | null) {
  const empty = { primaryOrigin: null, lanOrigin: null, servicePort: null };
  if (
    !identityDomain ||
    validateEdgeConfig(config, identityDomain) ||
    config.mode === 'bootstrap' ||
    config.mode === 'behind-proxy' ||
    config.tls.mode === 'internal'
  )
    return empty;
  const port = config.mode === 'standard' ? 443 : config.httpsPort;
  const origin = (domain: string) =>
    new URL(`https://${domain}:${port}`).origin;
  return {
    primaryOrigin: origin(config.webDomain ?? identityDomain),
    lanOrigin: config.lanDomain ? origin(config.lanDomain) : null,
    servicePort: port,
  };
}
