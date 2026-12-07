import assert from 'node:assert/strict';
import test from 'node:test';
import { preflightDeployment } from './preflight.mjs';

function fixture() {
  const calls = [];
  const plan = {
    registryEntry: null,
    dns: {
      network: { name: 'lab-shared', subnet: '192.168.210.0/28' },
      compose: { name: 'lab-shared-dns' },
    },
    nodes: ['alpha', 'bravo', 'charlie'].map((name, i) => ({
      project: `lab-${name}`,
      hostPort: 18000 + i,
    })),
  };
  const options = {
    docker: (args) => {
      calls.push(args);
      if (args[0] === 'info') return '28';
      return '';
    },
    routes: () => [
      { dst: 'default' },
      { dst: '192.168.108.0/24', dev: 'wg-test' },
    ],
    available: async () => true,
  };
  return { plan, calls, options };
}

test('successful preflight only issues read-only Docker calls', async () => {
  const { plan, calls, options } = fixture();
  assert.deepEqual(await preflightDeployment(plan, options), {
    checkedNodes: 3,
    resourcesCreated: false,
  });
  assert.equal(calls.length, 6);
  assert.ok(
    calls.every(([command]) => ['info', 'network', 'ps'].includes(command)),
  );
  assert.ok(
    calls
      .filter(([command]) => command === 'network')
      .every(([, action]) => action === 'ls'),
  );
});

for (const failure of [
  'project',
  'network name',
  'network subnet',
  'VPN route',
  'port',
]) {
  test(`rejects conflicting ${failure} without mutation`, async () => {
    const { plan, options } = fixture();
    const read = options.docker;
    options.docker = (args) => {
      if (failure === 'project' && args[0] === 'ps')
        return 'existing-container';
      if (failure.startsWith('network') && args[1] === 'ls')
        return 'network-id';
      if (failure.startsWith('network') && args[1] === 'inspect')
        return JSON.stringify([
          {
            Name: failure === 'network name' ? 'lab-shared' : 'protected',
            IPAM: { Config: [{ Subnet: '192.168.210.0/24' }] },
          },
        ]);
      return read(args);
    };
    if (failure === 'VPN route')
      options.routes = () => [{ dst: '192.168.208.0/20', dev: 'wg-test' }];
    if (failure === 'port') options.available = async () => false;
    await assert.rejects(
      preflightDeployment(plan, options),
      /exists|conflicts|unavailable/,
    );
  });
}

test('protects host routes even when represented as a single address', async () => {
  const { plan, options } = fixture();
  options.routes = () => [{ dst: '192.168.210.2', table: 100 }];
  await assert.rejects(preflightDeployment(plan, options), /host route/);
});

test('invalid plans are rejected before Docker access', async () => {
  const { plan, calls, options } = fixture();
  plan.nodes[0].project = 'soms';
  await assert.rejects(preflightDeployment(plan, options), /Invalid node/);
  assert.equal(calls.length, 0);
});

test('Docker or routing inspection failure prevents approval', async () => {
  const { plan, options } = fixture();
  options.routes = () => {
    throw new Error('routing inspection unavailable');
  };
  await assert.rejects(
    preflightDeployment(plan, options),
    /inspection unavailable/,
  );
});
