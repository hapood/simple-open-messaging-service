import https from 'node:https';
import { createSecureContext } from 'node:tls';
import { createDeploymentLookup } from './dns-lookup.mjs';

// One explicitly trusted origin per client. Never follow redirects or allow a
// caller to switch hosts while sending credentials. Cookies remain caller-owned.
export function createTrustedJsonClient({
  origin,
  ca,
  dnsServer,
  timeoutMs = 10000,
}) {
  const lookup =
    dnsServer === undefined ? undefined : createDeploymentLookup(dnsServer);
  const base = new URL(origin);
  if (
    base.protocol !== 'https:' ||
    base.username ||
    base.password ||
    base.pathname !== '/' ||
    base.search ||
    base.hash
  ) {
    throw new Error(
      'An HTTPS origin without credentials or a path is required',
    );
  }
  if (typeof ca !== 'string' || !ca.includes('-----BEGIN CERTIFICATE-----')) {
    throw new Error('Explicit PEM trust is required');
  }
  createSecureContext({ ca });
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) {
    throw new Error('Invalid HTTPS request timeout');
  }
  return async function post(path, body, { cookie } = {}) {
    if (
      typeof path !== 'string' ||
      !/^\/[a-zA-Z0-9/_-]+$/.test(path) ||
      path.startsWith('//')
    ) {
      throw new Error('Expected an absolute API path on the trusted origin');
    }
    const payload = JSON.stringify(body);
    return new Promise((resolve, reject) => {
      let timer;
      const fail = () => reject(new Error('Trusted HTTPS request failed'));
      const request = https.request(
        new URL(path, base),
        {
          method: 'POST',
          ca,
          rejectUnauthorized: true,
          lookup,
          // Do not reuse another client's connection or DNS selection.
          agent: false,
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(payload),
            ...(cookie ? { cookie } : {}),
          },
        },
        (response) => {
          const chunks = [];
          let size = 0;
          response.on('data', (chunk) => {
            size += chunk.length;
            if (size > 1024 * 1024) {
              request.destroy();
              fail();
            } else chunks.push(chunk);
          });
          response.on('error', fail);
          response.on('end', () => {
            if (response.statusCode < 200 || response.statusCode >= 300) {
              reject(
                new Error(
                  `HTTPS API rejected request (${response.statusCode})`,
                ),
              );
              return;
            }
            try {
              resolve({
                body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
                setCookies: response.headers['set-cookie'] ?? [],
              });
            } catch {
              reject(new Error('HTTPS API returned invalid JSON'));
            }
          });
        },
      );
      // Bound the whole operation, including DNS, TLS, and response streaming.
      timer = setTimeout(() => {
        request.destroy();
        fail();
      }, timeoutMs);
      request.on('close', () => clearTimeout(timer));
      request.on('error', fail);
      request.end(payload);
    });
  };
}
