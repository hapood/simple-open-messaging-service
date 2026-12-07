import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeAdministrator } from './initialize-admin.mjs';

function fixture(mode) {
  const calls = [];
  let changed = false;
  const input = {
    origin: 'https://node.example',
    ca: 'explicit-trust',
    bootstrapPassword: 'bootstrap-secret',
    permanentPassword: 'permanent-secret-123',
  };
  const options = {
    createClient: (trust) => {
      assert.deepEqual(trust, { origin: input.origin, ca: input.ca });
      return async (path, body, { cookie }) => {
        calls.push({ path, body, cookie });
        let data;
        if (path.endsWith('/login'))
          data =
            mode === '2fa'
              ? { twoFactorRequired: true }
              : { authenticated: true };
        if (path.endsWith('/me'))
          data = { mustChangePassword: mode === 'existing' ? false : !changed };
        if (path.endsWith('/set-initial-password')) {
          if (mode === 'lost-response')
            throw new Error(input.permanentPassword);
          changed = true;
        }
        if (mode === 'verification' && changed && path.endsWith('/me'))
          throw new Error('unavailable');
        return {
          body: { code: mode === 'business-error' ? 123 : 0, data },
          setCookies:
            mode === 'no-cookie'
              ? []
              : ['admin_session=synthetic; Secure; HttpOnly'],
        };
      };
    },
  };
  return { calls, input, options };
}

test('initializes using existing API and session, then logs out without returning secrets', async () => {
  const { calls, input, options } = fixture();
  const result = await initializeAdministrator(input, options);
  assert.deepEqual(result, {
    initialized: true,
    domainProvisioned: false,
    sessionRevoked: true,
  });
  assert.deepEqual(
    calls.map(({ path }) => path),
    [
      '/api/v1/admin/login',
      '/api/v1/admin/me',
      '/api/v1/admin/account/set-initial-password',
      '/api/v1/admin/me',
      '/api/v1/admin/logout',
    ],
  );
  assert.equal(calls[0].cookie, undefined);
  assert.ok(
    calls.slice(1).every(({ cookie }) => cookie === 'admin_session=synthetic'),
  );
  assert.equal(calls[2].body.newPassword, input.permanentPassword);
});

for (const mode of [
  'existing',
  '2fa',
  'no-cookie',
  'business-error',
  'lost-response',
  'verification',
]) {
  test(`initialization stops safely for ${mode}`, async () => {
    const { calls, input, options } = fixture(mode);
    await assert.rejects(initializeAdministrator(input, options), (error) => {
      assert.ok(!error.message.includes(input.permanentPassword));
      assert.ok(!error.message.includes(input.bootstrapPassword));
      return true;
    });
    const writes = calls.filter(({ path }) =>
      path.endsWith('/set-initial-password'),
    );
    assert.equal(
      writes.length,
      ['lost-response', 'verification'].includes(mode) ? 1 : 0,
    );
    if (['existing', 'lost-response', 'verification'].includes(mode))
      assert.ok(calls.at(-1).path.endsWith('/logout'));
  });
}
