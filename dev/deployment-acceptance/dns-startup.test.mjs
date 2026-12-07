import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForDeploymentDns } from './dns-startup.mjs';
import { startDeployment } from './start.mjs';

for (const failure of [false, true]) {
  test(`DNS readiness ${failure ? 'failure blocks apps' : 'precedes all apps'}`, async () => {
    const names = ['alpha', 'bravo', 'charlie'];
    const input = {
      image: 'soms:test',
      reservedHostPorts: [7668],
      nodes: names.map((name, i) => ({
        name,
        root: `/srv/lab/${name}`,
        project: `lab-${name}`,
        hostPort: 18000 + i,
      })),
      dns: {
        network: 'lab-shared',
        subnet: '192.0.2.0/28',
        gateway: '192.0.2.1',
        dnsAddress: '192.0.2.2',
        image: 'coredns/coredns:1.12.0',
        nodes: names.map((name, i) => ({
          name,
          domain: `${name}.test`,
          address: `192.0.2.${3 + i}`,
          databaseAddress: `192.0.2.${i + 6}`,
        })),
      },
    };
    const events = [];
    const networks = new Map();
    const options = {
      getuid: () => 0,
      ownership: () => {},
      preflight: async () => {},
      inspectDns: () => ({ root: '/srv/lab/dns', project: 'lab-shared-dns' }),
      waitDns: async () => {
        events.push('dns-ready');
        if (failure) throw new Error('unreachable');
      },
      docker: (args) => {
        if (args[0] === 'network' && args[1] === 'create') {
          const name = args.at(-1);
          networks.set(name, {
            Id: `id-${name}`,
            Name: name,
            Driver: 'bridge',
            Scope: 'local',
            Labels: { 'soms.acceptance.project': name },
            Containers: {},
            IPAM: {
              Config: [
                {
                  Subnet: args[args.indexOf('--subnet') + 1],
                  Gateway: args[args.indexOf('--gateway') + 1],
                },
              ],
            },
          });
          return `id-${name}`;
        }
        if (args[0] === 'network' && args[1] === 'inspect')
          return JSON.stringify([networks.get(args[2])]);
        if (args.includes('up')) events.push(args[args.indexOf('-p') + 1]);
        return '';
      },
    };
    if (failure)
      await assert.rejects(
        startDeployment(input, options),
        /retained resources/,
      );
    else assert.equal((await startDeployment(input, options)).ready, true);
    assert.deepEqual(
      events,
      failure
        ? ['lab-shared-dns', 'dns-ready']
        : [
            'lab-shared-dns',
            'dns-ready',
            'lab-alpha',
            'lab-bravo',
            'lab-charlie',
          ],
    );
  });
}

test('DNS readiness retries only bounded read-only verification', async () => {
  let calls = 0;
  await waitForDeploymentDns(
    {
      address: '192.0.2.2',
      endpoints: [{ domain: 'alpha.test', address: '192.0.2.3' }],
    },
    {
      resolver: {},
      attempts: 2,
      pause: async () => {},
      verify: async (expected) => {
        assert.equal(expected.port, 7667);
        if (++calls === 1) throw new Error('starting');
      },
    },
  );
  assert.equal(calls, 2);
});
