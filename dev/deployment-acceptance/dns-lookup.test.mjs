import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeploymentLookup } from './dns-lookup.mjs';

function query(lookup, options) {
  return new Promise((resolve, reject) =>
    lookup('alpha.test', options, (error, address, family) =>
      error ? reject(error) : resolve({ address, family }),
    ),
  );
}

test('explicit resolver supplies HTTPS lookup without changing the hostname', async () => {
  const seen = [];
  const lookup = createDeploymentLookup('192.0.2.2', {
    ipv4: async (host) => {
      seen.push(host);
      return ['192.0.2.3'];
    },
    ipv6: async (host) => {
      seen.push(host);
      return ['2001:db8::3'];
    },
  });
  assert.deepEqual(await query(lookup, { all: true }), {
    address: [
      { address: '192.0.2.3', family: 4 },
      { address: '2001:db8::3', family: 6 },
    ],
    family: undefined,
  });
  assert.deepEqual(await query(lookup, { family: 6 }), {
    address: '2001:db8::3',
    family: 6,
  });
  assert.ok(seen.every((host) => host === 'alpha.test'));
});

test('no address and resolver failure never fall back to host DNS', async () => {
  const lookup = createDeploymentLookup('192.0.2.2', {
    ipv4: async () => [],
    ipv6: async () => {
      throw Object.assign(new Error('absent'), { code: 'ENODATA' });
    },
  });
  await assert.rejects(query(lookup, {}), { code: 'ENOTFOUND' });
  const failed = createDeploymentLookup('192.0.2.2', {
    ipv4: async () => {
      throw new Error('SERVFAIL');
    },
    ipv6: async () => [],
  });
  await assert.rejects(query(failed, {}), /SERVFAIL/);
});
