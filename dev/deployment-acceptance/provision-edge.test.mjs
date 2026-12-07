import assert from 'node:assert/strict';
import test from 'node:test';
import { provisionEdge } from './provision-edge.mjs';

function fixture(failure) {
  const calls = [];
  const config = {
    mode: 'single-port',
    webDomain: 'web.example',
    httpsPort: 7667,
  };
  const input = {
    sessionCookie: 'admin_session=synthetic',
    domain: 'identity.example',
    config,
    candidateOrigin: 'https://web.example:17667',
    candidateCa: 'explicit-trust',
    bootstrapPost: async (path, body, options) => {
      calls.push({ path, body, options });
      if (failure === 'stage' && path.endsWith('/bind'))
        throw new Error('private diagnostic');
      return {
        body: {
          code: failure === 'apply' ? 123 : 0,
          data: path.endsWith('/apply')
            ? {
                applyId: 'apply-id',
                confirmToken: 'secret-token',
                deadlineAt:
                  failure === 'expired'
                    ? 9
                    : failure === 'string-time'
                      ? new Date(20).toISOString()
                      : 20,
              }
            : {},
        },
      };
    },
  };
  const options = {
    now: () => 10,
    createClient: (trust) => {
      assert.deepEqual(trust, {
        origin: input.candidateOrigin,
        ca: input.candidateCa,
      });
      return async (path, body, options) => {
        calls.push({ path, body, options });
        if (failure === 'confirm') throw new Error('secret-token');
        return {
          body: {
            code: 0,
            data:
              failure === 'mismatch'
                ? { ...config, webDomain: 'other.example' }
                : config,
          },
        };
      };
    },
  };
  return { input, options, calls };
}

test('stages without force, applies, and confirms only through candidate without session cookie', async () => {
  const { input, options, calls } = fixture();
  const result = await provisionEdge(input, options);
  assert.equal(result.confirmed, true);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0].body, { domain: 'identity.example', force: false });
  assert.equal(calls[1].options.cookie, input.sessionCookie);
  assert.equal(calls[2].options, undefined);
  assert.deepEqual(calls[2].body, {
    applyId: 'apply-id',
    confirmToken: 'secret-token',
  });
  assert.ok(!JSON.stringify(result).includes('secret-token'));
});

for (const failure of [
  'stage',
  'apply',
  'expired',
  'string-time',
  'confirm',
  'mismatch',
]) {
  test(`failure ${failure} never retries or blindly rolls back`, async () => {
    const { input, options, calls } = fixture(failure);
    await assert.rejects(provisionEdge(input, options), (error) => {
      assert.match(error.message, /inspect deployment status/);
      assert.ok(!error.message.includes('secret-token'));
      return true;
    });
    assert.ok(calls.length <= 3);
    assert.ok(!calls.some(({ path }) => path.endsWith('/rollback')));
    if (failure === 'expired' || failure === 'string-time')
      assert.equal(calls.length, 2);
  });
}

test('candidate hostname mismatch fails before mutations', async () => {
  const { input, options, calls } = fixture();
  input.candidateOrigin = 'https://unexpected.example';
  await assert.rejects(provisionEdge(input, options), /must match/);
  assert.equal(calls.length, 0);
});
