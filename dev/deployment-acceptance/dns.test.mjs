import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyDeploymentDns } from './dns.mjs';

function fixture() {
  return {
    input: {
      domain: 'identity.example',
      target: 'edge.example',
      port: 17667,
      addresses: ['192.0.2.10'],
    },
    options: {
      srv: async (name) => {
        assert.equal(name, '_somfp._tcp.identity.example');
        return [{ name: 'edge.example.', port: 17667, priority: 0, weight: 0 }];
      },
      ipv4: async () => ['192.0.2.10'],
      ipv6: async () => {
        throw Object.assign(new Error('absent'), { code: 'ENODATA' });
      },
    },
  };
}

test('verifies explicit SRV endpoint and addresses without claiming connectivity', async () => {
  const { input, options } = fixture();
  const result = await verifyDeploymentDns(input, options);
  assert.equal(result.dnsVerified, true);
  assert.equal(result.connectivityVerified, false);
});

for (const mismatch of [
  'missing SRV',
  'wrong target',
  'container port',
  'extra address',
  'missing address',
  'resolver failure',
]) {
  test(`rejects ${mismatch}`, async () => {
    const { input, options } = fixture();
    if (mismatch === 'missing SRV') options.srv = async () => [];
    if (mismatch === 'wrong target')
      options.srv = async () => [{ name: 'other.example', port: 17667 }];
    if (mismatch === 'container port')
      options.srv = async () => [{ name: 'edge.example', port: 7667 }];
    if (mismatch === 'extra address')
      options.ipv4 = async () => ['192.0.2.10', '192.0.2.11'];
    if (mismatch === 'missing address') options.ipv4 = async () => [];
    if (mismatch === 'resolver failure')
      options.ipv6 = async () => {
        throw new Error('SERVFAIL');
      };
    await assert.rejects(verifyDeploymentDns(input, options));
  });
}

test('normalizes equivalent IPv6 representations', async () => {
  const { input, options } = fixture();
  input.addresses.push('2001:db8:0:0::1');
  options.ipv6 = async () => ['2001:db8::1'];
  assert.equal((await verifyDeploymentDns(input, options)).dnsVerified, true);
});

test('bounds stalled DNS queries', async () => {
  const { input, options } = fixture();
  options.srv = () => new Promise(() => {});
  options.timeoutMs = 10;
  await assert.rejects(verifyDeploymentDns(input, options), /timed out/);
});
