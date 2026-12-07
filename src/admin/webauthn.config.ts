import { isIP } from 'node:net';
import { getDomain } from 'tldts';
import type { DeploymentOriginInfo } from '../deployment-identity/deployment-identity.service.js';

export type WebAuthnConfig =
  | { available: false }
  | { available: true; rpId: string; allowedOrigins: string[] };

/** Only confirmed HTTPS entry points authorize passkeys. Missing or incompatible
 * domains disable this capability, never the server or the account's MFA requirement.
 */
export function loadWebAuthnConfig(info: DeploymentOriginInfo): WebAuthnConfig {
  if (!info.primaryDomain || !info.primaryOrigin) return { available: false };
  const rpId = getDomain(info.primaryDomain, { allowPrivateDomains: true });
  if (!rpId) return { available: false };
  const allowedOrigins = [
    ...new Set(
      [info.primaryOrigin, info.lanOrigin].filter(
        (origin): origin is string => origin !== null,
      ),
    ),
  ];
  for (const origin of allowedOrigins) {
    try {
      const url = new URL(origin);
      if (
        url.protocol !== 'https:' ||
        url.origin !== origin ||
        isIP(url.hostname) ||
        (url.hostname !== rpId && !url.hostname.endsWith(`.${rpId}`))
      )
        return { available: false };
    } catch {
      return { available: false };
    }
  }
  return { available: true, rpId, allowedOrigins };
}
