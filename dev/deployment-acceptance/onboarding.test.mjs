import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeAdministrator } from './initialize-admin.mjs';

for (const failure of [null, 'apply', 'confirm', 'logout']) {
  test(`combined onboarding with ${failure ?? 'no failure'}`, async () => {
    const calls = [];
    let changed = false;
    const config = {
      mode: 'single-port',
      webDomain: 'public.example',
      httpsPort: 7667,
    };
    const input = {
      origin: 'https://bootstrap.example:17667',
      ca: 'bootstrap-trust',
      dnsServer: '192.0.2.2',
      bootstrapPassword: 'bootstrap-password',
      permanentPassword: 'permanent-password',
      deployment: {
        domain: 'identity.example',
        config,
        candidateOrigin: 'https://public.example:17667',
        candidateCa: 'candidate-trust',
      },
    };
    const createClient =
      ({ origin, ca, dnsServer }) =>
      async (path, body, options) => {
        assert.equal(dnsServer, input.dnsServer);
        calls.push({ origin, path, body, options });
        let data = {};
        if (origin === input.origin) {
          assert.equal(ca, input.ca);
          if (path.endsWith('/login')) data = { authenticated: true };
          else assert.equal(options.cookie, 'admin_session=synthetic');
          if (path.endsWith('/me')) data = { mustChangePassword: !changed };
          if (path.endsWith('/set-initial-password')) changed = true;
          if (path.endsWith('/apply')) {
            assert.equal(changed, true);
            if (failure === 'apply') throw new Error('synthetic failure');
            data = {
              applyId: 'apply',
              confirmToken: 'private-token',
              deadlineAt: Date.now() + 120000,
            };
          }
          if (path.endsWith('/logout') && failure === 'logout')
            throw new Error('unreachable');
        } else {
          assert.equal(origin, input.deployment.candidateOrigin);
          assert.equal(ca, input.deployment.candidateCa);
          assert.equal(options, undefined);
          assert.equal(path, '/api/v1/admin/deployment/edge/confirm');
          if (failure === 'confirm') throw new Error('private-token');
          data = config;
        }
        return {
          body: { code: 0, data },
          setCookies: ['admin_session=synthetic; Secure'],
        };
      };
    if (failure === 'apply' || failure === 'confirm') {
      await assert.rejects(
        initializeAdministrator(input, { createClient }),
        /password initialized; deployment outcome/,
      );
    } else {
      assert.deepEqual(await initializeAdministrator(input, { createClient }), {
        initialized: true,
        domainProvisioned: true,
        sessionRevoked: failure !== 'logout',
      });
    }
    assert.equal(
      calls.filter(({ path }) => path.endsWith('/set-initial-password')).length,
      1,
    );
    assert.equal(calls.at(-1).path, '/api/v1/admin/logout');
    assert.ok(!calls.some(({ path }) => path.endsWith('/rollback')));
  });
}
