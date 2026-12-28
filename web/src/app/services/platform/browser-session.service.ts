import { Inject, Injectable } from '@angular/core';
import { BrowserSessionOwner } from '../session/browser-session-owner';
import { SessionStore } from '../session/session-store';
import { deleteBrowserSessionCache } from '../session/browser-session-cache';
import { ClientStorage } from '../client-storage';
import { BrowserClientStorage } from '../browser-client-storage';
import { UserService } from '../user.service';
import { SessionLifecycleService } from '../session-lifecycle.service';
import { SessionStateService } from '../session-state.service';
import { resetNotificationSince } from '../browser-notification-checkpoint';
import { PLATFORM, type PlatformBridge } from '../platform-bridge';

/** Browser host adapter; no duplicate lifecycle or physical cleanup in UserService. */
@Injectable({ providedIn: 'root' })
export class BrowserSessionService extends BrowserSessionOwner {
  constructor(
    @Inject(ClientStorage) database: BrowserClientStorage,
    user: UserService,
    lifecycle: SessionLifecycleService,
    state: SessionStateService,
    @Inject(PLATFORM) platform: PlatformBridge,
  ) {
    super(
      new SessionStore(),
      {
        close: () => database.close(),
        initialize: async (session, _account, signal) => {
          await platform.clearSessionNotifications();
          signal.throwIfAborted();
          database.bindSessionCache(session);
          await database.initializeSessionCache();
          signal.throwIfAborted();
          await user.restoreWebdb(signal, session.id);
        },
        restore: async (session, _account, signal) => {
          database.bindSessionCache(session);
          await user.restoreWebdb(signal, session.id);
        },
        recreate: async (session) => {
          database.bindSessionCache(session);
          await database.recreateSessionCache();
        },
        delete: deleteBrowserSessionCache,
        prepareFreshCache: resetNotificationSince,
        resetState: () => {
          user.resetSessionState();
        },
      },
      () => {
        state.clear();
        lifecycle.invalidateSession();
      },
      (session, account) => {
        lifecycle.publishIdentity(session.id);
        state.admit(account);
      },
      { primary: location.origin, secondary: null },
      () => lifecycle.assertCanAuthenticate(),
      {
        current: () => lifecycle.capture().signal,
        abort: () => lifecycle.abortSessionWork(),
      },
    );
  }
}
