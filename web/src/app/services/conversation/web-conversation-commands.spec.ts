import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { firstValueFrom } from 'rxjs';
import { BrowserClientStorage } from '../browser-client-storage';
import { SessionLifecycleService } from '../session-lifecycle.service';
import { threadFeedSnapshot } from '../thread-feed.test-helper';
import { createSessionCacheDescriptor } from '../session/session-identity';
import { WebConversationCommands } from './web-conversation-commands';

// Command admission is independent of cached feed state. Only authoritative feed
// commits change persisted conversation facts; HTTP success is not a local patch.
describe('WebConversationCommands authoritative persistence boundary', () => {
  let storage: BrowserClientStorage;
  let commands: WebConversationCommands;
  let http: HttpTestingController;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    commands = TestBed.inject(WebConversationCommands);
    http = TestBed.inject(HttpTestingController);
    storage = new BrowserClientStorage(
      () => null,
      TestBed.inject(SessionLifecycleService),
    );
    storage.bindSessionCache(createSessionCacheDescriptor());
    await storage.openForUser('1');
  });

  afterEach(async () => {
    http.verify();
    await storage.closeAndDelete('1');
    storage.dispose();
  });

  it.each(['mute', 'pin'] as const)(
    'submits %s without changing profile, alias or another thread before the authoritative feed',
    async (kind) => {
      const state = threadFeedSnapshot(7, {
        profileAccount: 'peer',
        publisherNamespaceId: 0,
        profileRev: 4,
        alias: 'Private',
      });
      const other = threadFeedSnapshot(8, {
        profileAccount: 'other',
        publisherNamespaceId: 0,
        profileRev: 2,
        threadFeedId: 2,
        threadOrderId: 2,
      });
      await storage.mergeThreadStates([state, other], 2);
      const before = await storage.getThreadStates();
      const completed = vi.fn();
      storage.bindThreadFeedCompletionSink(completed);
      const command =
        kind === 'mute'
          ? commands.setMuted({ threadId: 7, muted: true })
          : commands.setPinned({ threadId: 7, pinned: true });
      http.expectNone((request) =>
        request.url.endsWith(
          `/thread/set-${kind === 'mute' ? 'muted' : 'pinned'}`,
        ),
      );
      const response = firstValueFrom(command);
      const request = http.expectOne((request) =>
        request.url.endsWith(
          `/thread/set-${kind === 'mute' ? 'muted' : 'pinned'}`,
        ),
      );
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toEqual(
        kind === 'mute'
          ? { threadId: 7, muted: true }
          : { threadId: 7, pinned: true },
      );
      expect(await storage.getThreadStates()).toEqual(before);
      request.flush({ code: 0 });
      expect(await response).toEqual({ code: 0 });
      expect(await storage.getThreadStates()).toEqual(before);
      expect(completed).not.toHaveBeenCalled();
      const confirmed = {
        ...state,
        threadFeedId: 3,
        muted: kind === 'mute',
        pinned: kind === 'pin',
        pinnedAt: kind === 'pin' ? 100 : null,
      };
      await storage.mergeThreadStates([confirmed], 3);
      await storage.mergeThreadStates([state], 1);
      await storage.close();
      await storage.openExistingForUser('1');
      const restored = await storage.getThreadStates();
      expect(restored).toHaveLength(2);
      expect(restored).toEqual(
        expect.arrayContaining([
          { ...confirmed, localReadSeq: 0 },
          { ...other, localReadSeq: 0 },
        ]),
      );
      expect(completed).not.toHaveBeenCalled();
    },
  );

  it('preserves missing and existing cache rows when the server rejects a command for an uncached thread', async () => {
    await storage.mergeThreadStates([
      threadFeedSnapshot(7, {
        profileAccount: 'peer',
        publisherNamespaceId: 0,
        profileRev: 2,
      }),
    ]);
    const before = await storage.getThreadStates();
    const response = firstValueFrom(
      commands.setMuted({ threadId: 8, muted: true }),
    );
    const request = http.expectOne((request) =>
      request.url.endsWith('/thread/set-muted'),
    );
    request.flush({ code: 403, message: 'Forbidden' });
    expect(await response).toEqual({ code: 403, message: 'Forbidden' });
    expect(await storage.getThreadStates()).toEqual(before);
    expect(await (await storage.db()).get('threads', 8)).toBeUndefined();
  });
});
