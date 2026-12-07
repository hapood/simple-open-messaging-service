import { describe, expect, it } from 'vitest';
import { loadWebAuthnConfig } from './webauthn.config.js';
import type { DeploymentOriginInfo } from '../deployment-identity/deployment-identity.service.js';

const configured: DeploymentOriginInfo = {
  primaryDomain: 'example.com',
  primaryOrigin: 'https://chat.example.com:8443',
  lanDomain: 'lan.example.com',
  lanOrigin: 'https://lan.example.com:8443',
  servicePort: 8443,
  adminPort: null,
};

describe('database-backed WebAuthn configuration', () => {
  it('uses exact confirmed origins and a shared registrable RP domain', () => {
    expect(loadWebAuthnConfig(configured)).toEqual({
      available: true,
      rpId: 'example.com',
      allowedOrigins: [
        'https://chat.example.com:8443',
        'https://lan.example.com:8443',
      ],
    });
  });
  it('does not require a domain or invent a bootstrap RP', () => {
    expect(loadWebAuthnConfig({ ...configured, primaryDomain: null })).toEqual({
      available: false,
    });
    expect(loadWebAuthnConfig({ ...configured, primaryOrigin: null })).toEqual({
      available: false,
    });
  });
  it.each([
    'http://chat.example.com',
    'https://other.example.net',
    'https://127.0.0.1',
    'https://chat.example.com/path',
    'not-a-url',
    'https://user:pass@chat.example.com',
  ])('rejects unauthorized origin %s', (primaryOrigin) => {
    expect(loadWebAuthnConfig({ ...configured, primaryOrigin })).toEqual({
      available: false,
    });
  });
  it('uses private suffix boundaries rather than authorizing unrelated tenants', () => {
    expect(
      loadWebAuthnConfig({
        ...configured,
        primaryDomain: 'one.github.io',
        primaryOrigin: 'https://one.github.io',
        lanOrigin: 'https://two.github.io',
      }),
    ).toEqual({ available: false });
  });
});
