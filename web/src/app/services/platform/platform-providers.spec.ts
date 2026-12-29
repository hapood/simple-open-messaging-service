import '@angular/compiler';
import { PLATFORM_PROVIDERS } from './platform-providers';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { PLATFORM, type PlatformBridge } from '../platform-bridge';
import {
  BROWSER_SESSION,
  BrowserSessionService,
} from '../browser-session.service';
import { CONVERSATION_COMMANDS } from '../conversation/conversation-commands.provider';
import { RELATIONSHIP_COMMANDS } from '../relationship/relationship-commands.provider';
import { NativeConversationCommands } from '../conversation/native-conversation-commands';
import { WebConversationCommands } from '../conversation/web-conversation-commands';
import { NativeRelationshipCommands } from '../relationship/native-relationship-commands';
import { WebRelationshipCommands } from '../relationship/web-relationship-commands';
import { ClientStorage } from '../client-storage';
import { STATE_FEED_WORKER_FACTORY } from './browser-storage-worker.provider';
import { provideClientStorage } from '../client-storage.provider';
import { BrowserClientStorage } from '../browser-client-storage';
import { NativeClientStorage } from '../native-client-storage';
import { NativeCommitEventsService } from '../native-commit-events.service';
import { AppDataLifetime } from '../app-data-lifetime.service';
import { ConversationFeedCompletions } from '../conversation/feed-completions.service';
import { COMPOSER_ADAPTER } from '../composer/composer-adapter.provider';
import { BrowserComposerAdapter } from '../composer/browser-composer.adapter';
import { NativeComposerAdapter } from '../composer/native-composer.adapter';
import { DOWNLOAD_ADAPTER } from '../download/download-adapter.provider';
import { BrowserDownloadAdapter } from '../download/browser-download.adapter';
import { NativeDownloadAdapter } from '../download/native-download.adapter';

// Deliberately expose only the assembly input: selection must not consult ambient
// runtime globals or call platform capabilities while resolving domain providers.
function platform(kind: PlatformBridge['kind']): Pick<PlatformBridge, 'kind'> {
  return { kind };
}

describe('platform provider assembly', () => {
  afterEach(() => TestBed.resetTestingModule());

  it.each(['desktop', 'android'] as const)('reuses the %s notification host', kind => {
    const notificationHost = { homeReady: vi.fn(), homeReleased: vi.fn() };
    TestBed.configureTestingModule({ providers: [
      { provide: PLATFORM, useValue: { kind, notificationHost } },
    ] });
    expect(TestBed.inject(PLATFORM_PROVIDERS).homeNotifications()).toBe(notificationHost);
  });

  it('selects browser owners lazily from the injected platform', () => {
    const conversation = {};
    const relationship = {};
    const session = {};
    const createSession = vi.fn(() => session);
    const createWorker = vi.fn(() => null);
    TestBed.configureTestingModule({
      providers: [
        provideClientStorage(),
        { provide: PLATFORM, useValue: platform('browser') },
        { provide: WebConversationCommands, useValue: conversation },
        { provide: WebRelationshipCommands, useValue: relationship },
        { provide: BrowserSessionService, useFactory: createSession },
        { provide: STATE_FEED_WORKER_FACTORY, useValue: createWorker },
      ],
    });
    expect(TestBed.inject(CONVERSATION_COMMANDS)).toBe(conversation);
    expect(TestBed.inject(RELATIONSHIP_COMMANDS)).toBe(relationship);
    expect(createSession).not.toHaveBeenCalled();
    expect(createWorker).not.toHaveBeenCalled();
    expect(TestBed.inject(BROWSER_SESSION)).toBe(session);
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(ClientStorage).constructor).toBe(BrowserClientStorage);
  });

  it.each(['desktop', 'android'] as const)(
    'selects %s without resolving browser owners or the worker factory',
    (kind) => {
      const forbidden = vi.fn(() => {
        throw new Error('browser dependency resolved');
      });
      TestBed.configureTestingModule({
        providers: [
          provideClientStorage(),
          { provide: PLATFORM, useValue: platform(kind) },
          { provide: WebConversationCommands, useFactory: forbidden },
          { provide: WebRelationshipCommands, useFactory: forbidden },
          { provide: BrowserSessionService, useFactory: forbidden },
          { provide: STATE_FEED_WORKER_FACTORY, useFactory: forbidden },
          {
            provide: NativeCommitEventsService,
            useValue: { committed$: new Subject() },
          },
        ],
      });
      expect(TestBed.inject(CONVERSATION_COMMANDS)).toBeInstanceOf(
        NativeConversationCommands,
      );
      expect(TestBed.inject(RELATIONSHIP_COMMANDS)).toBeInstanceOf(
        NativeRelationshipCommands,
      );
      expect(TestBed.inject(BROWSER_SESSION)).toBeNull();
      expect(TestBed.inject(PLATFORM_PROVIDERS).browserFeedWake()).toBeNull();
      expect(TestBed.inject(ClientStorage)).toBeInstanceOf(NativeClientStorage);
      expect(forbidden).not.toHaveBeenCalled();
    },
  );

  it.each(['browser', 'desktop', 'android'] as const)(
    'resolves a stable download adapter for %s without browser session ownership',
    (kind) => {
      const forbidden = vi.fn(() => {
        throw new Error('unrequested dependency resolved');
      });
      const native = { download: vi.fn(async () => undefined) };
      const createNative = vi.fn(() => native);
      TestBed.configureTestingModule({
        providers: [
          { provide: PLATFORM, useValue: platform(kind) },
          { provide: BrowserSessionService, useFactory: forbidden },
          { provide: STATE_FEED_WORKER_FACTORY, useFactory: forbidden },
          { provide: NativeDownloadAdapter, useFactory: createNative },
        ],
      });
      const adapter = TestBed.inject(DOWNLOAD_ADAPTER);
      expect(TestBed.inject(DOWNLOAD_ADAPTER)).toBe(adapter);
      if (kind === 'browser') {
        expect(adapter).toBeInstanceOf(BrowserDownloadAdapter);
        expect(createNative).not.toHaveBeenCalled();
      } else {
        expect(adapter).toBe(native);
        expect(createNative).toHaveBeenCalledTimes(1);
      }
      expect(forbidden).not.toHaveBeenCalled();
    },
  );

  it('binds storage to app lifetime and the domain completion sink', () => {
    const bindLifetime = vi.spyOn(
      BrowserClientStorage.prototype,
      'bindAppDataLifetime',
    );
    const bindSink = vi.spyOn(
      BrowserClientStorage.prototype,
      'bindThreadFeedCompletionSink',
    );
    const completions = { deliver: vi.fn() };
    TestBed.configureTestingModule({
      providers: [
        provideClientStorage(),
        { provide: PLATFORM, useValue: platform('browser') },
        { provide: STATE_FEED_WORKER_FACTORY, useValue: () => null },
        { provide: ConversationFeedCompletions, useValue: completions },
      ],
    });
    TestBed.inject(ClientStorage);
    expect(bindLifetime).toHaveBeenCalledWith(
      TestBed.inject(AppDataLifetime).signal,
    );
    expect(bindSink).toHaveBeenCalledTimes(1);
    const commit = { userId: 1, feedId: 2, heads: [] };
    bindSink.mock.calls[0][0](commit);
    expect(completions.deliver).toHaveBeenCalledWith(commit);
    bindLifetime.mockRestore();
    bindSink.mockRestore();
  });

  it.each(['browser', 'desktop', 'android'] as const)(
    'resolves the platform composer adapter lazily for %s',
    (kind) => {
      const browserComposer = {};
      const nativeComposer = {};
      const createBrowser = vi.fn(() => browserComposer);
      const createNative = vi.fn(() => nativeComposer);
      TestBed.configureTestingModule({
        providers: [
          { provide: PLATFORM, useValue: platform(kind) },
          { provide: BrowserComposerAdapter, useFactory: createBrowser },
          { provide: NativeComposerAdapter, useFactory: createNative },
        ],
      });
      expect(createBrowser).not.toHaveBeenCalled();
      expect(createNative).not.toHaveBeenCalled();
      const resolved = TestBed.inject(COMPOSER_ADAPTER);
      if (kind === 'browser') {
        expect(resolved).toBe(browserComposer);
        expect(createBrowser).toHaveBeenCalledTimes(1);
        expect(createNative).not.toHaveBeenCalled();
      } else {
        expect(resolved).toBe(nativeComposer);
        expect(createNative).toHaveBeenCalledTimes(1);
        expect(createBrowser).not.toHaveBeenCalled();
      }
    },
  );

  it('retains consumer token overrides without resolving the assembly', () => {
    const commands = {};
    TestBed.configureTestingModule({
      providers: [
        {
          provide: PLATFORM,
          useFactory: () => {
            throw new Error('platform resolved');
          },
        },
        { provide: DOWNLOAD_ADAPTER, useValue: commands },
        { provide: CONVERSATION_COMMANDS, useValue: commands },
        { provide: RELATIONSHIP_COMMANDS, useValue: commands },
        { provide: BROWSER_SESSION, useValue: null },
      ],
    });
    expect(TestBed.inject(DOWNLOAD_ADAPTER)).toBe(commands);
    expect(TestBed.inject(CONVERSATION_COMMANDS)).toBe(commands);
    expect(TestBed.inject(RELATIONSHIP_COMMANDS)).toBe(commands);
    expect(TestBed.inject(BROWSER_SESSION)).toBeNull();
  });
});
