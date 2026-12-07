import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  mkdirSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { planThreeNodeDeployment } from './plan.mjs';
import { materializeThreeNodePlan } from './materialize.mjs';

function fixture(t) {
  const parent = mkdtempSync('/tmp/opencode/dns-materialize-');
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const names = ['alpha', 'bravo', 'charlie'];
  const plan = planThreeNodeDeployment(
    {
      image: 'soms:test',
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
          databaseAddress: `192.0.2.${i + 6}`,
        })),
      },
    },
    readFileSync(new URL('../../deploy/compose.yaml', import.meta.url), 'utf8'),
  );
  return { plan, parent };
}

test('writes DNS project alongside instances with private directory and readable mounted configuration', (t) => {
  const { plan, parent } = fixture(t);
  const result = materializeThreeNodePlan(plan, { allowedParent: parent });
  assert.equal(result.dnsRoot, join(parent, 'dns'));
  assert.deepEqual(readdirSync(parent).sort(), [
    'alpha',
    'bravo',
    'charlie',
    'dns',
  ]);
  assert.equal(
    readFileSync(join(result.dnsRoot, 'Corefile'), 'utf8'),
    plan.dns.corefile,
  );
  assert.equal(
    readFileSync(join(result.dnsRoot, 'test.zone'), 'utf8'),
    plan.dns.zone,
  );
  assert.deepEqual(
    JSON.parse(readFileSync(join(result.dnsRoot, 'compose.yaml'), 'utf8')),
    plan.dns.compose,
  );
  assert.equal(statSync(result.dnsRoot).mode & 0o777, 0o700);
  assert.equal(statSync(join(result.dnsRoot, 'test.zone')).mode & 0o777, 0o644);
  assert.equal(result.networksCreated, false);
});

test('existing DNS directory prevents any instance writes', (t) => {
  const { plan, parent } = fixture(t);
  mkdirSync(join(parent, 'dns'));
  assert.throws(
    () => materializeThreeNodePlan(plan, { allowedParent: parent }),
    /DNS directory conflicts/,
  );
  assert.deepEqual(readdirSync(parent), ['dns']);
});

test('bad DNS contents fail before publishing instances and secrets', (t) => {
  const { plan, parent } = fixture(t);
  plan.dns.zone = undefined;
  assert.throws(() =>
    materializeThreeNodePlan(plan, { allowedParent: parent }),
  );
  assert.deepEqual(readdirSync(parent), []);
});
