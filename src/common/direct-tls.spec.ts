import { describe, expect, it } from 'vitest';
import { resolveDirectTlsPaths } from './direct-tls.js';

describe('resolveDirectTlsPaths', () => {
  it('disables direct TLS when both paths are unset', () => {
    expect(
      resolveDirectTlsPaths({ tlsCert: null, tlsKey: null }),
    ).toBeUndefined();
  });

  it('returns a complete certificate and key pair', () => {
    expect(
      resolveDirectTlsPaths({
        tlsCert: '/etc/ssl/chat/cert.pem',
        tlsKey: '/etc/ssl/chat/key.pem',
      }),
    ).toEqual({
      cert: '/etc/ssl/chat/cert.pem',
      key: '/etc/ssl/chat/key.pem',
    });
  });

  it('rejects either incomplete half of the pair', () => {
    expect(() =>
      resolveDirectTlsPaths({ tlsCert: '/cert.pem', tlsKey: null }),
    ).toThrow('must be configured together');
    expect(() =>
      resolveDirectTlsPaths({ tlsCert: null, tlsKey: '/key.pem' }),
    ).toThrow('must be configured together');
  });
});
