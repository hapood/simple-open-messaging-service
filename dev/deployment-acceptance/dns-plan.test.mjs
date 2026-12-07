import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { planThreeNodeDeployment } from './plan.mjs';
import { startDeployment } from './start.mjs';

const template = readFileSync(
  new URL('../../deploy/compose.yaml', import.meta.url),
  'utf8',
);
function input() {
  const names = ['alpha', 'bravo', 'charlie'];
  return {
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
      nodes: names
        .map((name, i) => ({
          name,
          domain: `${name}.test`,
          address: `192.0.2.${3 + i}`,
          databaseAddress: `192.0.2.${i + 6}`,
        }))
        .reverse(),
    },
  };
}

test('complete app manifests associate DNS endpoints by node name', () => {
  const plan = planThreeNodeDeployment(input(), template);
  assert.equal(plan.dns.address, '192.0.2.2');
  for (const [i, node] of plan.nodes.entries()) {
    assert.ok(node.compose.includes(`ipv4_address: '192.0.2.${3 + i}'`));
    assert.ok(node.compose.includes("dns: ['192.0.2.2']"));
    const dbSection = node.compose
      .split(`  ${node.name}-db:`)[1]
      .split('  app:')[0];
    assert.ok(dbSection.includes('acceptance'));
    assert.ok(dbSection.includes(`ipv4_address: '192.0.2.${6 + i}'`));
  }
});

for (const kind of [
  'overlap',
  'name collision',
  'missing endpoint',
  'duplicate endpoint',
]) {
  test(`rejects DNS plan ${kind}`, () => {
    const config = input();
    if (kind === 'overlap') {
      config.nodes[0].subnet = config.dns.subnet;
      config.nodes[0].gateway = config.dns.gateway;
    }
    if (kind === 'name collision') config.dns.network = config.nodes[0].project;
    if (kind === 'missing endpoint') config.dns.nodes.pop();
    if (kind === 'duplicate endpoint')
      config.dns.nodes[1] = config.dns.nodes[0];
    assert.throws(() => planThreeNodeDeployment(config, template));
  });
}

test('invalid DNS files prevent all Docker access', async () => {
  let accessed = false;
  await assert.rejects(
    startDeployment(input(), {
      getuid: () => 0,
      inspectDns: () => {
        throw new Error('DNS files invalid');
      },
      docker: () => {
        accessed = true;
      },
    }),
    /DNS files invalid/,
  );
  assert.equal(accessed, false);
});
