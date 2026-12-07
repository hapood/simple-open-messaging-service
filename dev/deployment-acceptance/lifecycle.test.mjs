import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { deployLabImage, ensureLabEnvironment } from './lifecycle.mjs';
import { runDeploy } from './deploy.mjs';
import { runEnvironment } from './environment.mjs';

const template = readFileSync(
  new URL('../../deploy/compose.yaml', import.meta.url),
  'utf8',
);

function input(parent) {
  const names = ['alpha', 'bravo', 'charlie'];
  return {
    image: 'soms:placeholder',
    reservedHostPorts: [7668],
    nodes: names.map((name, i) => ({
      name,
      root: join(parent, name),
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
        databaseAddress: `192.0.2.${6 + i}`,
      })),
    },
  };
}

test('environment is root-only and does not start application projects', async () => {
  await assert.rejects(
    runEnvironment(['/nonexistent', 'ENVIRONMENT'], { getuid: () => 1000 }),
    /root/,
  );
  const events = [];
  const planInput = input('/srv/lab');
  const { planThreeNodeDeployment } = await import('./plan.mjs');
  const plan = planThreeNodeDeployment(planInput, template);
  let created = null;
  await ensureLabEnvironment(planInput, {
    getuid: () => 0,
    chmod: (path) => events.push(`chmod ${path}`),
    preflight: async () => events.push('preflight'),
    materialize: () => events.push('materialize'),
    ownership: () => events.push('ownership'),
    inspectDns: () => ({ root: '/srv/lab/dns', project: 'lab-shared-dns' }),
    read: (path) =>
      plan.nodes.find((node) => path.startsWith(node.root)).compose,
    waitDns: async () => events.push('dns-ready'),
    docker: (args) => {
      events.push(args.join(' '));
      if (args[0] === 'network' && args[1] === 'inspect') {
        if (!created) throw new Error('network lab-shared not found');
        return JSON.stringify([created]);
      }
      if (args[0] === 'network' && args[1] === 'create') {
        created = {
          Id: 'net-id',
          Name: 'lab-shared',
          Driver: 'bridge',
          Scope: 'local',
          Labels: { 'soms.acceptance.project': 'lab-shared' },
          IPAM: { Config: [{ Subnet: '192.0.2.0/28', Gateway: '192.0.2.1' }] },
        };
        return 'net-id';
      }
      if (args[0] === 'ps') return '';
      return '';
    },
  });
  assert.equal(events.filter((event) => event === 'materialize').length, 1);
  assert.equal(
    events.some((event) => event.includes('lab-alpha')),
    false,
  );
  assert.ok(events.includes('dns-ready'));
  assert.ok(events.some((event) => event.startsWith('chmod ')));
});

test('deploy uses a local image override and does not require root or rewrite instance files', async (t) => {
  const parent = mkdtempSync('/tmp/opencode/lifecycle-deploy-');
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const config = input(parent);
  const { planThreeNodeDeployment } = await import('./plan.mjs');
  const plan = planThreeNodeDeployment(config, template);
  for (const node of plan.nodes) {
    mkdirSync(node.root, { recursive: true });
    writeFileSync(join(node.root, 'compose.yaml'), node.compose);
  }
  mkdirSync(join(parent, 'dns'));
  const calls = [];
  const result = await deployLabImage(config, 'soms:built-locally', {
    waitDns: async () => {},
    mkdirTemp: () => {
      const dir = join(parent, 'override');
      mkdirSync(dir);
      return dir;
    },
    docker: (args) => {
      calls.push(args);
      if (args[0] === 'network' && args[1] === 'inspect') {
        return JSON.stringify([
          {
            Id: 'net-id',
            Name: 'lab-shared',
            Driver: 'bridge',
            Scope: 'local',
            Labels: { 'soms.acceptance.project': 'lab-shared' },
            IPAM: {
              Config: [{ Subnet: '192.0.2.0/28', Gateway: '192.0.2.1' }],
            },
          },
        ]);
      }
      if (args[0] === 'ps') return 'dns-container';
      if (args[0] === 'image') return 'sha256:abc';
      return '';
    },
  });
  assert.equal(result.image, 'soms:built-locally');
  assert.equal(
    readFileSync(join(parent, 'alpha', 'compose.yaml'), 'utf8'),
    plan.nodes[0].compose,
  );
  const up = calls.find((args) => args.includes('up'));
  assert.ok(up.includes('-f'));
  assert.ok(up.includes(join(parent, 'override', 'image.yaml')));
  assert.equal(up.filter((arg) => arg === '-f').length, 2);
  assert.equal(
    calls.some((args) => args[0] === 'network' && args[1] === 'create'),
    false,
  );
});

test('deploy accepts a digest and never pulls or recreates the lab', async (t) => {
  const parent = mkdtempSync('/tmp/opencode/lifecycle-digest-');
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const config = input(parent);
  const { planThreeNodeDeployment } = await import('./plan.mjs');
  const plan = planThreeNodeDeployment(config, template);
  for (const node of plan.nodes) {
    mkdirSync(node.root, { recursive: true });
    writeFileSync(join(node.root, 'compose.yaml'), node.compose);
  }
  mkdirSync(join(parent, 'dns'));
  const digest = `soms@sha256:${'a'.repeat(64)}`;
  const calls = [];
  await deployLabImage(config, digest, {
    waitDns: async () => {},
    mkdirTemp: () => {
      const dir = join(parent, 'override');
      mkdirSync(dir);
      return dir;
    },
    docker: (args) => {
      calls.push(args[0] === 'compose' ? args.at(-1) : args.join(' '));
      if (args[1] === 'inspect' && args[0] === 'network') {
        return JSON.stringify([
          {
            Id: 'net-id',
            Name: 'lab-shared',
            Driver: 'bridge',
            Scope: 'local',
            Labels: { 'soms.acceptance.project': 'lab-shared' },
            IPAM: {
              Config: [{ Subnet: '192.0.2.0/28', Gateway: '192.0.2.1' }],
            },
          },
        ]);
      }
      if (args[0] === 'ps') return 'dns-container';
      if (args[0] === 'image') return 'sha256:deadbeef';
      return '';
    },
  });
  assert.ok(
    calls.some((call) =>
      String(call).includes('find /var/lib/postgresql/data'),
    ),
  );
  assert.equal(calls.includes('pull'), false);
  assert.equal(calls.includes('network create'), false);
  assert.equal(calls.filter((call) => call === 'app').length, 3);
});

test('deploy command does not demand root confirmation', async () => {
  await assert.rejects(runDeploy(['input.json', 'soms:local']), /Usage/);
});
