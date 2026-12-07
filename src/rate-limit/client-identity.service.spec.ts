import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyRequest } from 'fastify';
import { ClientIdentityService } from './client-identity.service.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'soms-client-identity-'));
  mkdirSync(join(root, 'data'));
  vi.spyOn(process, 'cwd').mockReturnValue(root);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function configure(listener: Record<string, unknown>) {
  writeFileSync(
    join(root, 'data', 'startup.json'),
    JSON.stringify({ listener }),
  );
}

function request(
  remoteAddress: string | undefined,
  forwardedFor?: string,
): FastifyRequest {
  return {
    raw: { socket: { remoteAddress } },
    headers: { ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}) },
  } as unknown as FastifyRequest;
}

describe('ClientIdentityService', () => {
  it('trusts no proxy by default', () => {
    expect(
      new ClientIdentityService().fromRequest(
        request('127.0.0.1', '2001:db8::123'),
      )?.address,
    ).toBe('127.0.0.1');
  });

  it('trusts loopback only when explicitly configured in the startup file', () => {
    configure({ trustedProxyCidrs: ['127.0.0.0/8', '::1/128'] });
    expect(
      new ClientIdentityService().fromRequest(
        request('127.0.0.1', '2001:db8::123'),
      )?.address,
    ).toBe('2001:db8::123');
  });

  it('ignores forwarded data when the raw peer is not explicitly trusted', () => {
    configure({ trustedProxyCidrs: ['127.0.0.0/8'] });
    expect(
      new ClientIdentityService().fromRequest(
        request('203.0.113.8', '198.51.100.9'),
      )?.address,
    ).toBe('203.0.113.8');
  });

  it('can explicitly trust no proxy when Fastify is the public edge', () => {
    configure({ trustedProxyCidrs: [] });
    expect(
      new ClientIdentityService().fromRequest(
        request('127.0.0.1', '198.51.100.9'),
      )?.address,
    ).toBe('127.0.0.1');
  });

  it('rejects invalid proxy configuration during construction', () => {
    configure({ trustedProxyCidrs: ['not-a-cidr'] });
    expect(() => new ClientIdentityService()).toThrow(
      'must contain valid CIDRs',
    );
  });

  it('accepts only the nearest forwarded address from a Unix peer', () => {
    configure({ socketPath: '/run/soms/backend.sock' });
    const service = new ClientIdentityService();
    expect(
      service.fromRequest(request(undefined, '203.0.113.8, 198.51.100.9'))
        ?.address,
    ).toBe('198.51.100.9');
    expect(
      service.fromRequest(request('127.0.0.1', '198.51.100.9')),
    ).toBeUndefined();
    expect(service.fromRequest(request(undefined))).toBeUndefined();
  });
});
