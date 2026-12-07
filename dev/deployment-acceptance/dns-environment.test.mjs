import assert from 'node:assert/strict';
import test from 'node:test';
import { planDnsEnvironment } from './dns-environment.mjs';
import { deploymentDnsResolver } from './dns.mjs';

function input() {
  return {
    network: 'acceptance-shared',
    subnet: '192.0.2.0/28',
    gateway: '192.0.2.1',
    dnsAddress: '192.0.2.2',
    image: 'coredns/coredns:1.12.0',
    nodes: ['alpha', 'bravo', 'charlie'].map((name, i) => ({
      domain: `${name}.test`,
      address: `192.0.2.${i + 3}`,
      databaseAddress: `192.0.2.${i + 6}`,
    })),
  };
}

test('shared /28 reserves all endpoints and DNS publishes no host ports', () => {
  const config = input();
  const result = planDnsEnvironment(config);
  assert.equal(result.compose.services.dns.ports, undefined);
  assert.equal(
    result.compose.services.dns.networks.acceptance.ipv4_address,
    config.dnsAddress,
  );
  assert.equal(result.compose.networks.acceptance.external, true);
  assert.ok(!result.corefile.includes('forward'));
  for (const [i, override] of result.appOverrides.entries()) {
    assert.deepEqual(Object.keys(override.compose.services), ['app']);
    assert.deepEqual(override.compose.services.app.dns, [config.dnsAddress]);
    assert.equal(
      override.compose.services.app.networks.acceptance.ipv4_address,
      config.nodes[i].address,
    );
    assert.ok(
      result.zone.includes(
        `${config.nodes[i].domain}. IN A ${config.nodes[i].address}`,
      ),
    );
    assert.ok(
      result.zone.includes(
        `_somfp._tcp.${config.nodes[i].domain}. IN SRV 0 0 7667 ${config.nodes[i].domain}.`,
      ),
    );
  }
  assert.deepEqual(result.networkCreateArgs, [
    'network',
    'create',
    '--driver',
    'bridge',
    '--subnet',
    config.subnet,
    '--gateway',
    config.gateway,
    config.network,
  ]);
});

for (const problem of [
  'database collides with app',
  'duplicate database address',
  'missing database address',
  'duplicate address',
  'gateway reused',
  'outside subnet',
  'broadcast',
  'unaligned',
  'duplicate domain',
  'nameserver domain',
  'injection',
  'public domain',
]) {
  test(`rejects ${problem}`, () => {
    const config = input();
    if (problem === 'database collides with app')
      config.nodes[0].databaseAddress = config.nodes[1].address;
    if (problem === 'duplicate database address')
      config.nodes[0].databaseAddress = config.nodes[1].databaseAddress;
    if (problem === 'missing database address')
      delete config.nodes[0].databaseAddress;
    if (problem === 'duplicate address')
      config.nodes[1].address = config.nodes[0].address;
    if (problem === 'gateway reused') config.nodes[0].address = config.gateway;
    if (problem === 'outside subnet') config.nodes[0].address = '192.0.3.1';
    if (problem === 'broadcast') config.nodes[0].address = '192.0.2.15';
    if (problem === 'unaligned') config.subnet = '192.0.2.1/28';
    if (problem === 'duplicate domain')
      config.nodes[1].domain = config.nodes[0].domain;
    if (problem === 'nameserver domain') config.nodes[0].domain = 'ns.test';
    if (problem === 'injection')
      config.nodes[0].domain = 'alpha.test\nmalicious';
    if (problem === 'public domain')
      config.nodes[0].domain = 'alpha.example.com';
    assert.throws(() => planDnsEnvironment(config));
  });
}

test('explicit DNS resolver requires an IP, not a host resolver fallback', () => {
  assert.throws(() => deploymentDnsResolver(''), /Explicit test DNS/);
  assert.throws(() => deploymentDnsResolver('localhost'), /Explicit test DNS/);
  const resolver = deploymentDnsResolver('192.0.2.2');
  assert.equal(typeof resolver.srv, 'function');
  assert.equal(typeof resolver.ipv4, 'function');
  assert.equal(typeof resolver.ipv6, 'function');
});
