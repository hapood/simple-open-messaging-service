import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const tsx = createRequire(import.meta.url).resolve('tsx');
function fixture(t, config = {}) {
  const root = mkdtempSync(join(tmpdir(), 'soms-docker-config-'));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data/startup.json'), JSON.stringify(config));
  // Test the actual helper against current TypeScript, without building an image
  // or using potentially stale compiled output from another working session.
  for (const helper of ['bootstrap', 'healthcheck']) {
    const text = readFileSync(
      new URL(`./${helper}.mjs`, import.meta.url),
      'utf8',
    );
    const source = text.replaceAll(
      /'\.\.\/dist\/src\/([^']+)\.js'/g,
      (_, path) =>
        JSON.stringify(new URL(`../src/${path}.ts`, import.meta.url).href),
    );
    writeFileSync(join(root, `${helper}.mjs`), source);
  }
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const ignoredEnvironment = {
  ...process.env,
  PORT: '1',
  SOMS_BACKEND_SOCKET: '/not-used.sock',
  SOMS_BOOTSTRAP_PORT: '80',
};
function bootstrap(root, command) {
  return spawnSync(
    process.execPath,
    ['--import', tsx, join(root, 'bootstrap.mjs'), command],
    {
      cwd: root,
      env: ignoredEnvironment,
      encoding: 'utf8',
      timeout: 15000,
    },
  );
}

test('Docker bootstrap uses default file listener and fixed 7667 without env configuration', (t) => {
  const root = fixture(t);
  const result = bootstrap(root, 'render');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /https:\/\/:7667/);
  assert.match(result.stdout, /127\.0\.0\.1:3000/);
  assert.match(result.stdout, /auto_https disable_redirects/);
  assert.match(
    result.stdout,
    /storage file_system \{\s+root \/app\/data\/caddy\s+\}/,
  );
  assert.match(result.stdout, /persist_config off/);
  assert.doesNotMatch(result.stdout, /not-used|:80\b/);
  const available = spawnSync('caddy', ['version'], { encoding: 'utf8' });
  const version = available.stdout?.match(/v?(\d+)\.(\d+)/);
  const supported =
    version &&
    (Number(version[1]) > 2 ||
      (Number(version[1]) === 2 && Number(version[2]) >= 10));
  if (available.status === 0 && supported) {
    const path = join(root, 'Caddyfile');
    writeFileSync(path, result.stdout);
    const adapted = spawnSync(
      'caddy',
      ['adapt', '--config', path, '--adapter', 'caddyfile'],
      {
        encoding: 'utf8',
      },
    );
    assert.equal(adapted.status, 0, adapted.stderr);
    const config = JSON.parse(adapted.stdout);
    assert.deepEqual(config.storage, {
      module: 'file_system',
      root: '/app/data/caddy',
    });
    assert.equal(config.admin.config.persist, false);
    const servers = Object.values(config.apps.http.servers);
    assert.deepEqual(
      servers.flatMap((server) => server.listen),
      [':7667'],
    );
    assert.equal(servers[0].automatic_https.disable_redirects, true);
  } else {
    t.diagnostic(
      'Caddy adaptation not run: requires Caddy 2.10+; Docker build gate checks the image binary',
    );
  }
});

test('Docker bootstrap and renderer honor startup.json socket and port', (t) => {
  const root = fixture(t, {
    listener: { socketPath: '/tmp/soms/backend.sock', port: 4567 },
  });
  assert.equal(bootstrap(root, 'socket').stdout, '/tmp/soms/backend.sock');
  const result = bootstrap(root, 'render');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /unix\/\/tmp\/soms\/backend.sock/);
  writeFileSync(
    join(root, 'data/startup.json'),
    JSON.stringify({ listener: { port: 4567 } }),
  );
  assert.match(bootstrap(root, 'render').stdout, /127\.0\.0\.1:4567/);
});

test('all-in-one bootstrap rejects TLS backend and malformed startup config before startup', (t) => {
  const root = fixture(t, { listener: { tlsCert: '/cert', tlsKey: '/key' } });
  assert.notEqual(bootstrap(root, 'socket').status, 0);
  writeFileSync(join(root, 'data/startup.json'), '{');
  const result = bootstrap(root, 'render');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Invalid JSON/);
});

for (const transport of ['tcp', 'socket']) {
  test(`healthcheck reads the ${transport} listener from the same startup file`, async (t) => {
    const root = fixture(t);
    const server = http.createServer((request, response) => {
      assert.equal(request.url, '/api/v1/client/compat');
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ code: 0, data: { apiVersion: 1 } }));
    });
    const socketPath = join(root, 'backend.sock');
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(
        transport === 'tcp' ? { host: '127.0.0.1', port: 0 } : socketPath,
        resolve,
      );
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const listener =
      transport === 'tcp' ? { port: server.address().port } : { socketPath };
    writeFileSync(
      join(root, 'data/startup.json'),
      JSON.stringify({ listener }),
    );
    const result = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ['--import', tsx, join(root, 'healthcheck.mjs')],
        {
          cwd: root,
          env: ignoredEnvironment,
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 15000,
        },
      );
      let stderr = '';
      child.stderr.on('data', (data) => {
        stderr += data;
      });
      child.on('error', reject);
      child.on('exit', (code) => resolve({ code, stderr }));
    });
    assert.equal(result.code, 0, result.stderr);
  });
}
