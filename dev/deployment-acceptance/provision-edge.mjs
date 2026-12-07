import { createTrustedJsonClient } from './https-json.mjs';

// The caller supplies an authenticated bootstrap client and the independently
// reviewed candidate origin/trust. No session cookies cross between origins.
export async function provisionEdge(
  {
    bootstrapPost,
    sessionCookie,
    domain,
    config,
    candidateOrigin,
    candidateCa,
    dnsServer,
    forceRebind = false,
  },
  { createClient = createTrustedJsonClient, now = Date.now } = {},
) {
  if (
    typeof bootstrapPost !== 'function' ||
    !/^admin_session=[^\s;,]+$/.test(sessionCookie ?? '')
  ) {
    throw new Error('An authenticated bootstrap client is required');
  }
  const candidate = new URL(candidateOrigin);
  if (
    typeof domain !== 'string' ||
    !domain ||
    domain !== domain.toLowerCase() ||
    config?.webDomain !== candidate.hostname ||
    !['standard', 'single-port'].includes(config?.mode)
  ) {
    throw new Error(
      'Candidate origin must match the explicit public Edge configuration',
    );
  }
  const candidatePost = createClient({
    origin: candidateOrigin,
    ca: candidateCa,
    ...(dnsServer === undefined ? {} : { dnsServer }),
  });
  async function bootstrap(path, body) {
    return unwrap(
      await bootstrapPost(`/api/v1/admin/deployment/${path}`, body, {
        cookie: sessionCookie,
      }),
    );
  }
  let phase = 'stage';
  try {
    // A re-bind replaces an identity that is already bound. The candidate
    // config stops serving the previous domain once it loads, so the
    // confirmation below always goes to the candidate origin.
    await bootstrap('identity/bind', {
      domain,
      force: forceRebind === true,
    });
    phase = 'apply';
    const applied = await bootstrap('edge/apply', { config });
    if (
      typeof applied?.applyId !== 'string' ||
      !applied.applyId ||
      typeof applied.confirmToken !== 'string' ||
      !applied.confirmToken ||
      !Number.isSafeInteger(applied.deadlineAt) ||
      applied.deadlineAt <= now()
    ) {
      throw new Error('Invalid or expired apply response');
    }
    phase = 'confirm';
    const confirmed = unwrap(
      await candidatePost('/api/v1/admin/deployment/edge/confirm', {
        applyId: applied.applyId,
        confirmToken: applied.confirmToken,
      }),
    );
    if (
      confirmed?.webDomain !== config.webDomain ||
      confirmed?.mode !== config.mode
    ) {
      throw new Error('Confirmed configuration does not match the candidate');
    }
    return { confirmed: true, domain, candidateOrigin };
  } catch {
    // The server owns the deadline and automatic rollback. A lost confirmation
    // response may hide success, so never issue rollback or retries blindly.
    throw new Error(
      `Edge provisioning stopped during ${phase}; inspect deployment status before retrying`,
    );
  }
}

function unwrap(response) {
  if (response?.body?.code !== 0)
    throw new Error('Deployment API rejected the request');
  return response.body.data;
}
