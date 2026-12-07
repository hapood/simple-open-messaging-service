import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runAcceptance } from './run.mjs';

function fixture(t) {
  const parent = mkdtempSync('/tmp/opencode/acceptance-cli-');
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const names = ['alpha', 'bravo', 'charlie'];
  const input = {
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
  };
  const file = join(parent, 'input.json');
  writeFileSync(file, JSON.stringify(input));
  return file;
}

test('plan needs no root and never invokes execution dependencies', async (t) => {
  const file = fixture(t);
  const forbidden = () => {
    throw new Error('unexpected execution');
  };
  const plan = await runAcceptance(['plan', file], {
    getuid: () => 1000,
    preflight: forbidden,
    materialize: forbidden,
    start: forbidden,
  });
  assert.equal(plan.nodes.length, 3);
  assert.equal(plan.dns.address, '192.0.2.2');
});

test('check performs only preflight', async (t) => {
  const file = fixture(t);
  let checked = false;
  await runAcceptance(['check', file], {
    preflight: async (plan) => {
      checked = true;
      assert.ok(plan.dns);
    },
  });
  assert.equal(checked, true);
});

for (const operation of ['prepare', 'start']) {
  test(`${operation} requires both root and exact confirmation before file access`, async () => {
    await assert.rejects(
      runAcceptance([operation, '/nonexistent', operation.toUpperCase()], {
        getuid: () => 1000,
      }),
      /requires root/,
    );
    await assert.rejects(
      runAcceptance([operation, '/nonexistent', 'yes'], { getuid: () => 0 }),
      /exact operation/,
    );
  });
}

test('invalid or implicit operations are refused', async () => {
  await assert.rejects(runAcceptance([]), /Usage/);
  await assert.rejects(runAcceptance(['delete', '/nonexistent']), /Usage/);
  await assert.rejects(
    runAcceptance(['plan', '/nonexistent', 'START']),
    /Unexpected confirmation/,
  );
});
