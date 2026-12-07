import { sharedDns } from './test-fixture.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { startDeployment } from './start.mjs';

function fixture() {
  const input = {
    image: 'soms:test',
    dns: sharedDns(),
    reservedHostPorts: [7667, 7668],
    nodes: ['alpha', 'bravo', 'charlie'].map((name, i) => ({
      name,
      root: `/srv/acceptance/${name}`,
      project: `lab-${name}`,
      hostPort: 18000 + i,
    })),
  };
  const events = [];
  const options = {
    getuid: () => 0,
    preflight: async () => {
      events.push(['preflight']);
    },
    ownership: () => {
      events.push(['ownership']);
    },
    inspectDns: () => ({
      root: '/srv/acceptance/dns',
      project: 'lab-shared-dns',
    }),
    waitDns: async () => {},
    docker: (args) => {
      events.push(args);
      if (args[0] === 'network' && args[1] === 'inspect') {
        const node = {
          project: input.dns.network,
          subnet: input.dns.subnet,
          gateway: input.dns.gateway,
        };
        return JSON.stringify([
          {
            Id: `id-${node.project}`,
            Name: node.project,
            Driver: 'bridge',
            Scope: 'local',
            Containers: {},
            Labels: { 'soms.acceptance.project': node.project },
            IPAM: { Config: [{ Subnet: node.subnet, Gateway: node.gateway }] },
          },
        ]);
      }
      return args[0] === 'network' ? `id-${args.at(-1)}` : '';
    },
  };
  return { input, events, options };
}

test('validates all nodes and pulls images before creating networks and starting', async () => {
  const { input, events, options } = fixture();
  const result = await startDeployment(input, options);
  assert.equal(result.ready, true);
  assert.equal(result.adminProvisioned, false);
  assert.equal(result.networks.length, 1);
  assert.equal(result.startedProjects.length, 4);
  assert.deepEqual(events.slice(0, 2), [['preflight'], ['ownership']]);
  const firstNetwork = events.findIndex(([command]) => command === 'network');
  assert.equal(
    events.slice(0, firstNetwork).filter((args) => args.includes('config'))
      .length,
    4,
  );
  assert.equal(
    events.slice(0, firstNetwork).filter((args) => args.includes('pull'))
      .length,
    4,
  );
  assert.equal(
    events.slice(0, firstNetwork).filter(([command]) => command === 'preflight')
      .length,
    2,
  );
  for (const args of events.filter((args) => args.includes('up'))) {
    assert.deepEqual(args.slice(-5), [
      'up',
      '-d',
      '--wait',
      '--wait-timeout',
      '120',
    ]);
    assert.ok(args.includes('/dev/null'));
    assert.ok(!args.includes('soms'));
  }
});

for (const step of ['config', 'pull', 'network', 'up']) {
  test(`failure at ${step} stops without deleting resources`, async () => {
    const { input, events, options } = fixture();
    const run = options.docker;
    options.docker = (args) => {
      const value = run(args);
      if (args.includes(step)) throw new Error(`synthetic ${step} failure`);
      return value;
    };
    await assert.rejects(startDeployment(input, options), (error) => {
      assert.match(error.message, /retained resources/);
      assert.equal(error.progress.startedProjects.length, 0);
      assert.equal(error.progress.networks.length, step === 'up' ? 1 : 0);
      assert.equal(
        error.progress.attemptedProject,
        step === 'up' ? 'lab-shared-dns' : null,
      );
      return true;
    });
    assert.ok(
      !events.some((args) =>
        args.some((value) => ['down', 'rm', 'prune'].includes(value)),
      ),
    );
    if (step === 'config' || step === 'pull')
      assert.ok(!events.some(([command]) => command === 'network'));
  });
}

for (const mismatch of ['id', 'subnet', 'label', 'occupied']) {
  test(`network ${mismatch} mismatch prevents container startup`, async () => {
    const { input, events, options } = fixture();
    const run = options.docker;
    options.docker = (args) => {
      const result = run(args);
      if (args[0] !== 'network' || args[1] !== 'inspect') return result;
      const [network] = JSON.parse(result);
      if (mismatch === 'id') network.Id = 'replacement';
      if (mismatch === 'subnet') network.IPAM.Config[0].Subnet = '10.0.0.0/8';
      if (mismatch === 'label') network.Labels = {};
      if (mismatch === 'occupied') network.Containers = { foreign: {} };
      return JSON.stringify([network]);
    };
    await assert.rejects(startDeployment(input, options), (error) => {
      assert.match(error.cause.message, /no longer matches/);
      assert.equal(error.progress.networks.length, 1);
      return true;
    });
    assert.ok(!events.some((args) => args.includes('up')));
  });
}

test('network replacement after creation is rejected before up', async () => {
  const { input, events, options } = fixture();
  const run = options.docker;
  let inspections = 0;
  options.docker = (args) => {
    const result = run(args);
    if (args[0] === 'network' && args[1] === 'inspect' && ++inspections === 2) {
      const [network] = JSON.parse(result);
      network.Id = 'replacement';
      return JSON.stringify([network]);
    }
    return result;
  };
  await assert.rejects(startDeployment(input, options), /retained resources/);
  assert.ok(!events.some((args) => args.includes('up')));
});

for (const foreign of [false, true]) {
  test(`shared network ${foreign ? 'rejects foreign membership' : 'accepts already started project members'}`, async () => {
    const { input, events, options } = fixture();
    const run = options.docker;
    const members = new Map();
    options.docker = (args) => {
      if (args[0] === 'container' && args[1] === 'inspect') {
        return JSON.stringify([{ Config: { Labels: members.get(args[2]) } }]);
      }
      const value = run(args);
      if (args.includes('up')) {
        const project = args[args.indexOf('-p') + 1];
        const services =
          project === 'lab-shared-dns'
            ? ['dns']
            : ['app', `${project.slice(4)}-db`];
        for (const service of services)
          members.set(`${project}-${service}`, {
            'com.docker.compose.project': foreign ? 'unrelated' : project,
            'com.docker.compose.service': service,
          });
      }
      if (args[0] === 'network' && args[1] === 'inspect') {
        const [network] = JSON.parse(value);
        network.Containers = Object.fromEntries(
          [...members.keys()].map((id) => [id, {}]),
        );
        return JSON.stringify([network]);
      }
      return value;
    };
    if (foreign) {
      await assert.rejects(startDeployment(input, options), (error) => {
        assert.match(error.cause.message, /no longer matches/);
        assert.deepEqual(error.progress.startedProjects, ['lab-shared-dns']);
        return true;
      });
    } else {
      const result = await startDeployment(input, options);
      assert.equal(result.networks.length, 1);
      assert.equal(result.startedProjects.length, 4);
    }
    assert.equal(
      events.filter((args) => args[0] === 'network' && args[1] === 'create')
        .length,
      1,
    );
  });
}

test('nonroot makes no Docker or ownership calls', async () => {
  const { input, events, options } = fixture();
  await assert.rejects(
    startDeployment(input, { ...options, getuid: () => 1000 }),
    /requires root/,
  );
  assert.equal(events.length, 0);
});

test('a late project collision is not adopted', async () => {
  const { input, events, options } = fixture();
  const run = options.docker;
  options.docker = (args) =>
    args[0] === 'ps' ? 'foreign-container' : run(args);
  await assert.rejects(startDeployment(input, options), (error) => {
    assert.match(error.cause.message, /appeared during startup/);
    return true;
  });
  assert.ok(!events.some((args) => args.includes('up')));
});
