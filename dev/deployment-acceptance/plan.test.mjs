import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planThreeNodeDeployment } from './plan.mjs';
import { sharedDns } from './test-fixture.mjs';

const template = readFileSync(
  new URL('../../deploy/compose.yaml', import.meta.url),
  'utf8',
);
function input() {
  return {
    image: 'soms:test',
    reservedHostPorts: [80, 443, 7667, 7668],
    dns: sharedDns(),
    nodes: ['alpha', 'bravo', 'charlie'].map((name, i) => ({
      name,
      root: `/srv/soms-lab/${name}`,
      project: `lab-${name}`,
      hostPort: 18000 + i,
    })),
  };
}

test('three independent projects use one network and unique unpublished databases', () => {
  const result = planThreeNodeDeployment(input(), template);
  assert.equal(result.registryEntry, null);
  assert.equal(result.dns.network.subnet, '192.0.2.0/28');
  assert.equal(result.dns.networkCreateArgs.at(-1), 'lab-shared');
  for (const node of result.nodes) {
    assert.equal(node.network, undefined);
    assert.equal(node.databaseHost, `${node.name}-db`);
    assert.match(node.compose, new RegExp(`name: ${node.project}`));
    assert.match(node.compose, new RegExp(`source: '${node.root}/postgres'`));
    assert.match(
      node.compose,
      new RegExp(`source: '${node.root}/data/database_password'`),
    );
    assert.match(
      node.compose,
      new RegExp(`      ${node.name}-db:\\n        condition: service_healthy`),
    );
    const [db, app] = node.compose.split('  app:');
    assert.doesNotMatch(db, /^\s+ports:/m);
    assert.doesNotMatch(
      node.compose,
      /^\s+db:|\blab:|\/var\/lib\/soms\/app|\/etc\/soms/m,
    );
    assert.equal((app.match(/type: bind/g) ?? []).length, 1);
    assert.match(app, new RegExp(`source: '${node.root}/data'`));
    assert.match(app, new RegExp(`- '${node.hostPort}:7667'`));
    assert.equal((node.compose.match(/external: true/g) ?? []).length, 1);
  }
});

for (const [name, mutate, message] of [
  [
    'production project',
    (x) => (x.nodes[0].project = 'soms'),
    /production Compose/,
  ],
  [
    'production root',
    (x) => (x.nodes[0].root = '/var/lib/soms/app'),
    /production instance/,
  ],
  ['registry', (x) => (x.nodes[0].root = '/etc/soms/lab'), /registry/],
  [
    'nested root',
    (x) => (x.nodes[1].root = `${x.nodes[0].root}/bravo`),
    /contain/,
  ],
  ['reserved port', (x) => (x.nodes[0].hostPort = 7668), /reserved/],
  [
    'duplicate port',
    (x) => (x.nodes[0].hostPort = x.nodes[1].hostPort),
    /Duplicate/,
  ],
  ['legacy network', (x) => (x.nodes[0].subnet = '192.0.2.32/29'), /Per-node/],
  ['missing shared network', (x) => delete x.dns, /Explicit shared/],
  ['undersized network', (x) => (x.dns.subnet = '192.0.2.0/29'), /\/28/],
]) {
  test(`rejects ${name}`, () => {
    const config = input();
    mutate(config);
    assert.throws(() => planThreeNodeDeployment(config, template), message);
  });
}
