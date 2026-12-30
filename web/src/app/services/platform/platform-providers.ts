import { BrowserPreferenceStorage, type PreferenceStorage } from '../preference-storage';
import { NativePreferenceStorage } from '../native-preference-storage';
import type { AppStateKeyValueStorage } from '../app-state-storage';
import { BrowserAppStateStorage } from '../browser-app-state-storage';
import { NativeAppStateStorage } from '../native-app-state-storage';
import { HttpClient } from '@angular/common/http';
import { BrowserSendFiles } from '../browser-send-files.service';
import { BrowserUploadExecutionAdapter, NativeUploadExecutionAdapter, type UploadExecutionAdapter } from '../upload-execution.adapter';
import { createCallAdapterChoice } from './call-composition';
import type { CallAdapterChoice } from '../call-adapter';
import { inject, InjectionToken } from '@angular/core';
import { STATE_FEED_WORKER_FACTORY } from './browser-storage-worker.provider';
import { type ClientStorage } from '../client-storage';
import { PLATFORM } from '../platform-bridge';
import { AppDataLifetime } from '../app-data-lifetime.service';
import { SessionLifecycleService } from '../session-lifecycle.service';
import { ConversationFeedCompletions } from '../conversation/feed-completions.service';
import type { ConversationCommands } from '../conversation/commands';
import { NativeConversationCommands } from '../conversation/native-conversation-commands';
import { WebConversationCommands } from '../conversation/web-conversation-commands';
import type { RelationshipCommands } from '../relationship/commands';
import { NativeRelationshipCommands } from '../relationship/native-relationship-commands';
import { WebRelationshipCommands } from '../relationship/web-relationship-commands';
import { BrowserClientStorage } from '../browser-client-storage';
import { NativeClientStorage } from '../native-client-storage';
import { BrowserSessionService } from './browser-session.service';
import { createBrowserFeedWake } from './browser-feed-wake';
import { BrowserHomeNotifications } from './browser-home-notifications';
import type { HomeNotifications } from './notification-host';
import type { DownloadAdapter } from '../download/download.contract';
import { BrowserDownloadAdapter } from '../download/browser-download.adapter';
import { NativeDownloadAdapter } from '../download/native-download.adapter';
import type { PlatformComposer } from '../composer/composer-session.contract';
import { BrowserComposerAdapter } from '../composer/browser-composer.adapter';
import { NativeComposerAdapter } from '../composer/native-composer.adapter';

import {
  createRealtimeTransportFactory,
  type RealtimeTransportFactory,
} from './realtime-composition';

interface PlatformProviders {
  preferenceStorage(): PreferenceStorage;
  appStateStorage(): AppStateKeyValueStorage;
  readonly realtimeTransportFactory: RealtimeTransportFactory;
  callAdapterChoice(): CallAdapterChoice;
  composerAdapter(): PlatformComposer;
  createPaneComposer(): PlatformComposer;
  downloadAdapter(): DownloadAdapter;
  uploadAdapter(): UploadExecutionAdapter;
  conversationCommands(): ConversationCommands;
  relationshipCommands(): RelationshipCommands;
  browserSession(): BrowserSessionService | null;
  homeNotifications(): HomeNotifications;
  browserFeedWake(): ReturnType<typeof createBrowserFeedWake> | null;
  createStorage(): ClientStorage;
}

/** Select once per injector. Callbacks resolve only the requested domain owner,
 * in the consuming token's injection context; no browser authority is created
 * simply because another native capability is requested. */
export const PLATFORM_PROVIDERS = new InjectionToken<PlatformProviders>(
  'PlatformProviders',
  {
    providedIn: 'root',
    factory: () => {
      const platform = inject(PLATFORM);
      const callAdapterChoice = () => createCallAdapterChoice(platform);
      const realtimeTransportFactory = createRealtimeTransportFactory(platform);
      if (platform.kind === 'browser') {
        return {
          preferenceStorage: () => new BrowserPreferenceStorage(),
          appStateStorage: () => new BrowserAppStateStorage(),
          callAdapterChoice,
          composerAdapter: () => inject(BrowserComposerAdapter),
          createPaneComposer: () => new BrowserComposerAdapter(),
          realtimeTransportFactory,
          uploadAdapter: () => new BrowserUploadExecutionAdapter(inject(HttpClient), inject(BrowserSendFiles)),
          downloadAdapter: () => new BrowserDownloadAdapter(),
          conversationCommands: () => inject(WebConversationCommands),
          relationshipCommands: () => inject(WebRelationshipCommands),
          browserSession: () => inject(BrowserSessionService),
          homeNotifications: () => inject(BrowserHomeNotifications),
          browserFeedWake: createBrowserFeedWake,
          createStorage: () =>
            new BrowserClientStorage(
              inject(STATE_FEED_WORKER_FACTORY),
              inject(SessionLifecycleService),
            ),
        };
      }
      return {
        preferenceStorage: () => new NativePreferenceStorage(),
        appStateStorage: () => new NativeAppStateStorage(),
        realtimeTransportFactory,
        callAdapterChoice,
        composerAdapter: () => inject(NativeComposerAdapter),
        createPaneComposer: () => new NativeComposerAdapter(),
        uploadAdapter: () => new NativeUploadExecutionAdapter(),
        downloadAdapter: () => inject(NativeDownloadAdapter),
        conversationCommands: () => inject(NativeConversationCommands),
        relationshipCommands: () => inject(NativeRelationshipCommands),
        browserSession: () => null,
        homeNotifications: () => platform.notificationHost,
        browserFeedWake: () => null,
        createStorage: () =>
          new NativeClientStorage(inject(SessionLifecycleService)),
      };
    },
  },
);

export function createPlatformStorage(): ClientStorage {
  const storage = inject(PLATFORM_PROVIDERS).createStorage();
  storage.bindAppDataLifetime(inject(AppDataLifetime).signal);
  const completions = inject(ConversationFeedCompletions);
  storage.bindThreadFeedCompletionSink((commit) => completions.deliver(commit));
  return storage;
}
