import { sharedDns } from './test-fixture.mjs';
import assert from 'node:assert/strict';
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { planThreeNodeDeployment } from './plan.mjs';
import { materializeThreeNodePlan } from './materialize.mjs';
import { prepareInstanceOwnership } from './ownership.mjs';

function fixture(t) {
  const parent = mkdtempSync('/tmp/opencode/ownership-');
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const plan = planThreeNodeDeployment(
    {
      image: 'soms:test',
      dns: sharedDns(),
      reservedHostPorts: [7668],
      nodes: ['alpha', 'bravo', 'charlie'].map((name, i) => ({
        name,
        root: join(parent, name),
        project: `lab-${name}`,
        hostPort: 18000 + i,
      })),
    },
    readFileSync(new URL('../../deploy/compose.yaml', import.meta.url), 'utf8'),
  );
  materializeThreeNodePlan(plan, { allowedParent: parent });
  const calls = [];
  const options = {
    getuid: () => 0,
    chown: (...args) => calls.push(args),
    stat: (path) => {
      const value = lstatSync(path);
      value.uid = 0;
      return value;
    },
  };
  return { plan, calls, options };
}

test('checks all three instances then applies only explicit ownership entries', (t) => {
  const { plan, calls, options } = fixture(t);
  assert.deepEqual(prepareInstanceOwnership(plan, options), {
    ownershipApplied: true,
    instances: 3,
  });
  assert.equal(calls.length, 21);
  for (const node of plan.nodes) {
    assert.ok(
      calls.some(
        ([path, uid, gid]) =>
          path === join(node.root, 'data/database_password') &&
          uid === 1000 &&
          gid === 70,
      ),
    );
    assert.ok(
      calls.some(
        ([path, uid, gid]) =>
          path === join(node.root, 'postgres') && uid === 70 && gid === 70,
      ),
    );
  }
});

test('nonroot is rejected before ownership operations', (t) => {
  const { plan, calls, options } = fixture(t);
  assert.throws(
    () => prepareInstanceOwnership(plan, { ...options, getuid: () => 1000 }),
    /requires root/,
  );
  assert.equal(calls.length, 0);
});

test('invalid third node prevents any ownership changes to earlier nodes', (t) => {
  const { plan, calls, options } = fixture(t);
  writeFileSync(join(plan.nodes[2].root, 'postgres/PG_VERSION'), '17\n');
  assert.throws(
    () => prepareInstanceOwnership(plan, options),
    /empty PostgreSQL/,
  );
  assert.equal(calls.length, 0);
});

test('modified Compose is rejected before ownership changes', (t) => {
  const { plan, calls, options } = fixture(t);
  writeFileSync(join(plan.nodes[1].root, 'compose.yaml'), 'name: unrelated\n');
  assert.throws(
    () => prepareInstanceOwnership(plan, options),
    /differs from the reviewed plan/,
  );
  assert.equal(calls.length, 0);
});

test('a startup database host pointing to another instance blocks all ownership changes', (t) => {
  const { plan, calls, options } = fixture(t);
  const path = join(plan.nodes[0].root, 'data/startup.json');
  const startup = JSON.parse(readFileSync(path, 'utf8'));
  startup.database.host = 'bravo-db';
  writeFileSync(path, JSON.stringify(startup));
  assert.throws(
    () => prepareInstanceOwnership(plan, options),
    /database configuration/,
  );
  assert.equal(calls.length, 0);
});

test('ownership failure is propagated rather than reporting a ready instance', (t) => {
  const { plan, options } = fixture(t);
  assert.throws(
    () =>
      prepareInstanceOwnership(plan, {
        ...options,
        chown: () => {
          throw new Error('chown denied');
        },
      }),
    /chown denied/,
  );
});
