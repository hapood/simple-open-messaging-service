import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import { join } from 'node:path';
import test from 'node:test';
import { createTrustedJsonClient } from './https-json.mjs';

function certificate(root, name) {
  const key = join(root, `${name}.key`);
  const cert = join(root, `${name}.pem`);
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  return { key: readFileSync(key), cert: readFileSync(cert, 'utf8') };
}

test('HTTPS uses explicit trust and refuses redirects, bad responses, and untrusted certificates', async (t) => {
  const root = mkdtempSync('/tmp/opencode/acceptance-tls-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const identity = certificate(root, 'server');
  const other = certificate(root, 'untrusted');
  let redirected = false;
  const server = https.createServer(identity, (req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/destination' });
      res.end();
      return;
    }
    if (req.url === '/destination') redirected = true;
    if (req.url === '/invalid') {
      res.end('not JSON');
      return;
    }
    if (req.url === '/hang') return;
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      res.setHeader('set-cookie', 'admin_session=synthetic; Secure; HttpOnly');
      res.end(
        JSON.stringify({
          received: JSON.parse(Buffer.concat(chunks)),
          cookie: req.headers.cookie,
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = `https://127.0.0.1:${server.address().port}`;
  const post = createTrustedJsonClient({ origin, ca: identity.cert });
  const result = await post(
    '/admin/login',
    { password: 'synthetic' },
    { cookie: 'test=value' },
  );
  assert.equal(result.body.received.password, 'synthetic');
  assert.equal(result.body.cookie, 'test=value');
  assert.equal(result.setCookies.length, 1);
  await assert.rejects(post('/redirect', {}), /302/);
  assert.equal(redirected, false);
  await assert.rejects(post('/invalid', {}), /invalid JSON/);
  await assert.rejects(post('//foreign/path', {}), /trusted origin/);
  await assert.rejects(
    createTrustedJsonClient({ origin, ca: other.cert })('/admin/login', {}),
    /HTTPS request failed/,
  );
  await assert.rejects(
    createTrustedJsonClient({ origin, ca: identity.cert, timeoutMs: 100 })(
      '/hang',
      {},
    ),
    /HTTPS request failed/,
  );
});

test('rejects insecure origins or missing trust before sending requests', () => {
  assert.throws(
    () => createTrustedJsonClient({ origin: 'http://localhost', ca: '' }),
    /HTTPS origin/,
  );
  assert.throws(
    () =>
      createTrustedJsonClient({
        origin: 'https://user:password@localhost',
        ca: '',
      }),
    /HTTPS origin/,
  );
  assert.throws(
    () => createTrustedJsonClient({ origin: 'https://localhost' }),
    /Explicit PEM trust/,
  );
});
