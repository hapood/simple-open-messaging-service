import assert from 'node:assert/strict';
import test from 'node:test';
import { preflightDeployment } from './preflight.mjs';

function fixture() {
  const plan = {
    registryEntry: null,
    nodes: ['alpha', 'bravo', 'charlie'].map((name, i) => ({
      project: `lab-${name}`,
      hostPort: 18000 + i,
    })),
    dns: {
      network: { name: 'lab-shared', subnet: '192.0.2.0/28' },
      compose: { name: 'lab-shared-dns' },
    },
  };
  const calls = [];
  const ports = [];
  const options = {
    docker: (args) => {
      calls.push(args);
      return '';
    },
    routes: () => [{ dst: 'default' }],
    available: async (port) => {
      ports.push(port);
      return true;
    },
  };
  return { plan, calls, ports, options };
}

test('checks DNS project as well as node projects without probing host DNS port', async () => {
  const { plan, calls, ports, options } = fixture();
  await preflightDeployment(plan, options);
  assert.ok(
    calls.some((args) =>
      args.includes('label=com.docker.compose.project=lab-shared-dns'),
    ),
  );
  assert.deepEqual(ports, [18000, 18001, 18002]);
});

for (const conflict of [
  'project',
  'network name',
  'network subnet',
  'route',
  'project collision',
]) {
  test(`rejects shared DNS ${conflict}`, async () => {
    const { plan, options } = fixture();
    if (conflict === 'project collision')
      plan.dns.network.name = plan.nodes[0].project;
    if (conflict === 'route')
      options.routes = () => [{ dst: '192.0.2.0/28', dev: 'wg-protected' }];
    const run = options.docker;
    options.docker = (args) => {
      if (
        conflict === 'project' &&
        args.includes('label=com.docker.compose.project=lab-shared-dns')
      )
        return 'existing-container';
      if (conflict.startsWith('network') && args[1] === 'ls')
        return 'network-id';
      if (conflict.startsWith('network') && args[1] === 'inspect')
        return JSON.stringify([
          {
            Name: conflict === 'network name' ? 'lab-shared' : 'other-network',
            IPAM: {
              Config: [
                {
                  Subnet:
                    conflict === 'network subnet'
                      ? '192.0.2.0/28'
                      : '198.51.100.0/24',
                },
              ],
            },
          },
        ]);
      return run(args);
    };
    await assert.rejects(preflightDeployment(plan, options), /exists|conflict/);
  });
}
