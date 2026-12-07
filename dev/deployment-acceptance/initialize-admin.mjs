import { createTrustedJsonClient } from './https-json.mjs';
import { provisionEdge } from './provision-edge.mjs';

// First-login only. Passwords are supplied from private files by the caller,
// never returned in results. No database or deployment identity shortcuts.
export async function initializeAdministrator(
  { origin, ca, dnsServer, bootstrapPassword, permanentPassword, deployment },
  { createClient = createTrustedJsonClient } = {},
) {
  if (
    typeof bootstrapPassword !== 'string' ||
    !bootstrapPassword ||
    typeof permanentPassword !== 'string' ||
    permanentPassword.length < 12 ||
    permanentPassword === bootstrapPassword
  ) {
    throw new Error('Distinct bootstrap and permanent passwords are required');
  }
  const post = createClient({
    origin,
    ca,
    ...(dnsServer === undefined ? {} : { dnsServer }),
  });
  let cookie;
  async function api(path, body = {}) {
    const response = await post(`/api/v1/admin/${path}`, body, { cookie });
    if (response.body?.code !== 0)
      throw new Error('Administrator API rejected initialization');
    return response;
  }
  const login = await api('login', {
    account: 'admin',
    password: bootstrapPassword,
  });
  if (login.body.data?.authenticated !== true) {
    throw new Error(
      'Initialization requires a fresh password-authenticated administrator',
    );
  }
  const sessions = login.setCookies.filter((value) =>
    value.startsWith('admin_session='),
  );
  if (sessions.length !== 1)
    throw new Error('Administrator login did not establish one session');
  cookie = sessions[0].split(';')[0];
  if (!/^admin_session=[^\s;,]+$/.test(cookie))
    throw new Error('Invalid administrator session cookie');
  let changed = false;
  let passwordVerified = false;
  let domainProvisioned = false;
  let sessionRevoked = false;
  try {
    const before = (await api('me')).body.data;
    if (before?.mustChangePassword !== true) {
      throw new Error(
        'Administrator password is already initialized; refusing to overwrite it',
      );
    }
    await api('account/set-initial-password', {
      newPassword: permanentPassword,
    });
    changed = true;
    const after = (await api('me')).body.data;
    if (after?.mustChangePassword !== false)
      throw new Error('Administrator initialization could not be verified');
    passwordVerified = true;
    if (deployment) {
      await provisionEdge(
        {
          ...deployment,
          dnsServer,
          bootstrapPost: post,
          sessionCookie: cookie,
        },
        { createClient },
      );
      domainProvisioned = true;
    }
  } catch {
    // A lost response may hide a committed password update. Never retry this
    // operation automatically or print server errors containing credentials.
    throw new Error(
      passwordVerified
        ? 'Administrator password initialized; deployment outcome requires inspection before retrying'
        : changed
          ? 'Password update acknowledged but verification failed; inspect the account before retrying'
          : 'Administrator initialization stopped; verify account state before retrying',
    );
  } finally {
    try {
      await api('logout');
      sessionRevoked = true;
    } catch {
      /* Session expiry remains server-owned. */
    }
    cookie = undefined;
  }
  return { initialized: true, domainProvisioned, sessionRevoked };
}
