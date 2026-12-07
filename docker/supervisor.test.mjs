import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// Run the real supervisor with disposable child executables. Only absolute
// container paths are relocated; signals, waits and readiness budgets are real.
async function runSupervisor(t, scenario) {
  const root = mkdtempSync(join(tmpdir(), 'soms-supervisor-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  mkdirSync(join(root, 'data/bootstrap-tls'), { recursive: true });
  for (const name of ['cert.pem', 'key.pem'])
    writeFileSync(join(root, 'data/bootstrap-tls', name), 'fixture');
  const socket = join(root, 'admin/caddy-admin.sock');
  const events = join(root, 'events');
  writeFileSync(events, '');
  const source = readFileSync(
    new URL('./supervisor.sh', import.meta.url),
    'utf8',
  )
    .replaceAll('/tmp/soms/caddy-admin.sock', socket)
    .replaceAll('/app', root);
  const script = join(root, 'supervisor.sh');
  writeFileSync(script, source);
  function executable(name, body) {
    writeFileSync(join(bin, name), `#!${process.execPath}\n${body}`, {
      mode: 0o700,
    });
  }
  const common = `
    const fs = require('node:fs');
    const record = value => fs.appendFileSync(${JSON.stringify(events)}, value + '\\n');
    const scenario = ${JSON.stringify(scenario)};
  `;
  executable(
    'node',
    `${common}
    if (process.argv[2] === 'docker/bootstrap.mjs') process.exit(0);
    if (process.argv[2] === 'dist/scripts/migrate-db.js') process.exit(0);
    record('backend-start');
    process.on('SIGTERM', () => { record('backend-term'); process.exit(0); });
    if (scenario === 'stop') process.stdout.write('backend-ready\\n');
    if (scenario === 'backend-failure' || scenario === 'backend-zero') setTimeout(() => { record('backend-failure'); process.exit(scenario === 'backend-zero' ? 0 : 1); }, 100);
    setInterval(() => {}, 1000);
  `,
  );
  executable(
    'caddy',
    `${common}
    record('caddy-start');
    process.on('SIGTERM', () => { record('caddy-term'); process.exit(0); });
    if (scenario === 'early-failure') process.exit(7);
    if (scenario !== 'not-ready') require('node:net').createServer().listen(${JSON.stringify(socket)});
    if (scenario === 'caddy-failure') setInterval(() => {
      if (fs.readFileSync(${JSON.stringify(events)}, 'utf8').includes('backend-start')) process.exit(9);
    }, 50);
    setInterval(() => {}, 1000);
  `,
  );
  const child = spawn('bash', [script], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (text) => {
    stderr += text;
  });
  child.stdout.setEncoding('utf8').on('data', (text) => {
    if (scenario === 'stop' && text.includes('backend-ready'))
      child.kill('SIGTERM');
  });
  const timeout = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), 20000);
  t.after(() => {
    clearTimeout(timeout);
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
    rmSync(root, { recursive: true, force: true });
  });
  const [code, signal] = await once(child, 'close');
  assert.equal(signal, null, stderr);
  return {
    code,
    stderr,
    events: readFileSync(events, 'utf8').trim().split('\n'),
  };
}

test('backend failure terminates Caddy and propagates a nonzero status', async (t) => {
  const result = await runSupervisor(t, 'backend-failure');
  assert.equal(result.code, 1, result.stderr);
  assert.deepEqual(result.events, [
    'caddy-start',
    'backend-start',
    'backend-failure',
    'caddy-term',
  ]);
});

test('an unexpected successful backend exit is still a supervisor failure', async (t) => {
  const result = await runSupervisor(t, 'backend-zero');
  assert.equal(result.code, 1, result.stderr);
  assert.ok(result.events.includes('caddy-term'));
});

test('Caddy failure terminates the backend and propagates the failing status', async (t) => {
  const result = await runSupervisor(t, 'caddy-failure');
  assert.equal(result.code, 9, result.stderr);
  assert.deepEqual(result.events, [
    'caddy-start',
    'backend-start',
    'backend-term',
  ]);
});

test('Caddy exiting before readiness prevents backend startup', async (t) => {
  const result = await runSupervisor(t, 'early-failure');
  assert.equal(result.code, 1);
  assert.deepEqual(result.events, ['caddy-start']);
  assert.match(result.stderr, /ERROR.*exited before/);
});

test('requested shutdown stops both children and exits successfully', async (t) => {
  const result = await runSupervisor(t, 'stop');
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.events.includes('backend-term'));
  assert.ok(result.events.includes('caddy-term'));
});

test('readiness timeout stops Caddy without starting the backend', async (t) => {
  const result = await runSupervisor(t, 'not-ready');
  assert.equal(result.code, 1);
  assert.deepEqual(result.events, ['caddy-start']);
  assert.match(result.stderr, /ERROR.*readiness deadline exceeded/);
});
