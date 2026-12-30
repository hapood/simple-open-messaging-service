import type { NativeSession } from './native-session';
import { tauriInvoke } from './internal/native-ipc';

export const nativeSession: NativeSession = {
  resetFrontend: (sessionUuid) =>
    tauriInvoke('native_reset_frontend_storage', { sessionUuid }),
  beginLogin: () => tauriInvoke('native_db_begin_login'),
  activate: (token, sessionUuid, account) =>
    tauriInvoke('set_session_token', { token, sessionUuid, account }),
  restore: (token, sessionUuid) =>
    tauriInvoke('login_session_for_token', { token, sessionUuid }),
  validateCache: () => tauriInvoke('native_db_validate_cache'),
  recreateCache: (sessionUuid) =>
    tauriInvoke('native_db_recreate_cache', { sessionUuid }),
  clearToken: (sessionUuid) =>
    tauriInvoke('clear_session_token', { sessionUuid }),
  beginLogout: () => tauriInvoke('begin_logout'),
  logoutStatus: () => tauriInvoke('logout_status'),
  tryLogout: () => tauriInvoke('try_logout'),
  cancelLogoutAttempt: () => tauriInvoke('cancel_logout_attempt'),
  finishLogout: (localOnly) => tauriInvoke('finish_logout', { localOnly }),
};
