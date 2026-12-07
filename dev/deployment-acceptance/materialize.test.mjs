import { sharedDns } from './test-fixture.mjs';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { materializeThreeNodePlan } from './materialize.mjs';
import { planThreeNodeDeployment } from './plan.mjs';
import { readFileSync as readTemplate } from 'node:fs';
import { fileURLToPath } from 'node:url';

const template = readTemplate(
  fileURLToPath(new URL('../../deploy/compose.yaml', import.meta.url)),
  'utf8',
);

test('materializes three instance roots without networks, containers, or /etc/soms', (t) => {
  const parent = mkdtempSync(join(tmpdir(), 'soms-lab-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const names = ['alpha', 'bravo', 'charlie'];
  const planned = planThreeNodeDeployment(
    {
      image: 'ghcr.io/example/soms:lab',
      dns: sharedDns(),
      reservedHostPorts: [80, 443, 7667, 7668],
      nodes: names.map((name, index) => ({
        name,
        root: join(parent, name),
        project: `soms-lab-${name}`,
        hostPort: 18000 + index,
      })),
    },
    template,
  );
  let calls = 0;
  const result = materializeThreeNodePlan(planned, {
    allowedParent: parent,
  });
  const passwords = new Set();
  assert.equal(result.registryEntry, null);
  assert.equal(result.networksCreated, false);
  assert.equal(result.ownershipApplied, false);
  assert.deepEqual(readdirSync(parent).sort(), [...names, 'dns']);
  for (const node of result.nodes) {
    const compose = readFileSync(join(node.root, 'compose.yaml'), 'utf8');
    assert.match(compose, new RegExp(`source: '${node.root}/data'`));
    assert.doesNotMatch(compose, /\/etc\/soms/);
    assert.equal(
      readFileSync(join(node.root, 'data/startup.json'), 'utf8').includes(
        '"runtime":"docker"',
      ),
      true,
    );
    for (const file of ['database_password', 'admin_bootstrap_password']) {
      const password = readFileSync(join(node.root, 'data', file), 'utf8');
      assert.match(password, /^[a-f0-9]{48}\n$/);
      passwords.add(password);
    }
    assert.equal(
      statSync(join(node.root, 'data/database_password')).mode & 0o777,
      0o640,
    );
    assert.equal(statSync(join(node.root, 'data')).mode & 0o777, 0o700);
    assert.equal(
      JSON.parse(readFileSync(join(node.root, 'data/startup.json'), 'utf8'))
        .database.host,
      `${node.name}-db`,
    );
    calls += 1;
  }
  assert.equal(calls, 3);
  assert.equal(passwords.size, 6);
  assert.throws(
    () => materializeThreeNodePlan(planned, { allowedParent: parent }),
    /overwrite existing instance root/,
  );
});

function fixture(t) {
  const parent = mkdtempSync('/tmp/opencode/soms-materialize-');
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const plan = planThreeNodeDeployment(
    {
      image: 'soms:test',
      dns: sharedDns(),
      reservedHostPorts: [7668],
      nodes: ['alpha', 'bravo', 'charlie'].map((name, index) => ({
        name,
        root: join(parent, name),
        project: `lab-${name}`,
        hostPort: 18000 + index,
      })),
    },
    template,
  );
  return { parent, plan };
}

test('rejects traversal and duplicate node names before writing', (t) => {
  const { parent, plan } = fixture(t);
  const invalid = structuredClone(plan);
  invalid.nodes[0].name = '../outside';
  assert.throws(
    () => materializeThreeNodePlan(invalid, { allowedParent: parent }),
    /Invalid node name/,
  );
  invalid.nodes[0] = structuredClone(invalid.nodes[1]);
  assert.throws(
    () => materializeThreeNodePlan(invalid, { allowedParent: parent }),
    /Duplicate node name/,
  );
  assert.deepEqual(readdirSync(parent), []);
});

test('refuses dangling destination links without writing other nodes', (t) => {
  const { parent, plan } = fixture(t);
  symlinkSync(join(parent, 'missing'), plan.nodes[1].root);
  assert.throws(
    () => materializeThreeNodePlan(plan, { allowedParent: parent }),
    /overwrite existing/,
  );
  assert.deepEqual(readdirSync(parent), ['bravo']);
});

test('generation failure leaves no partially published instances or secrets', (t) => {
  const { parent, plan } = fixture(t);
  let count = 0;
  assert.throws(
    () =>
      materializeThreeNodePlan(plan, {
        allowedParent: parent,
        generateSecret: () => {
          if (++count === 3) throw new Error('generation failed');
          return 'synthetic-private-password';
        },
      }),
    /generation failed/,
  );
  assert.deepEqual(readdirSync(parent), []);
});
