import {
  computed,
  effect,
  inject,
  Injectable,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { parseNotificationOpening } from '../../../../shared/notification-opening';
import {
  notificationTargetKey,
  parseNotificationTarget,
} from '../../../../shared/notification-target';
import { SessionLifecycleService } from './session-lifecycle.service';
import {
  validThreadNavigationId,
  type ThreadNavigationIntent,
} from './thread-navigation-intent';
import { UserService } from './user.service';
import {
  type ForwardWorkspacePage,
  type WorkspacePage,
} from './workspace-page';

export type TopSection = 'chats' | 'settings' | 'profile';

/** One-shot visual intent for opening a chat. Ordinary navigation stays lightweight; a successful group
 *  join may opt into the celebratory reveal. The intent is tied to a thread so a later navigation cannot
 *  accidentally replay it on another conversation. */
export type ChatOpenTransition = 'standard' | 'group-joined';

/** Transitional Workspace selection and URL mirror. Page popup stacks are owned
 * outside this service. TODO: Replace navigation with application-owned admission
 * and serialized history operations while retaining deep-link validation. */
@Injectable({ providedIn: 'root' })
export class NavStateMachineService {
  private readonly userService = inject(UserService);
  /** Last-seen {@link UserService.sessionUserId} for the session-end effect — gates the reset to fire only
   *  on a real session → no-session edge (id → null), not on every signal read nor at boot (starts null). */
  private prevSessionId: number | null = null;

  /** Sole navigation target for every workspace page kind. */
  readonly workspacePage = signal<WorkspacePage | undefined>(undefined);
  /** Chat-only consumers derive their binding; they never own workspace navigation. */
  readonly chatThreadId = computed(() => {
    const page = this.workspacePage();
    return page?.kind === 'chat' ? page.threadId : undefined;
  });

  openForward(page: ForwardWorkspacePage): void {
    const threadId = this.chatThreadId();
    if (threadId !== undefined) this.stashThreadLayers(threadId);
    this.workspacePage.set(page);
    this.chatOpening.set(undefined);
    this.chatOpenIntent.set('tab');
    this._navigationRevision.update((value) => value + 1);
  }

  openWorkspacePage(page: WorkspacePage): void {
    if (page.kind === 'chat')
      this.openChat(page.threadId, { intent: 'switch' });
    else {
      this.openForward(page);
      this.chatOpenIntent.set('switch');
    }
  }
  /** Each explicit entry is observable even when the existing chat stays mounted. */
  readonly chatOpening = signal<
    { threadId: number; latestSeq: number } | undefined
  >(undefined);
  private readonly _navigationRevision = signal(0);
  readonly navigationRevision = this._navigationRevision.asReadonly();
  /** A notification cold URL is scoped, unlike an ordinary user-entered deep link.
   * Capture it before mirroring strips the query; the coordinator validates the
   * session before selecting its thread. */
  readonly bootstrapNotificationIntent: ThreadNavigationIntent | null;
  private readonly pendingChatTransition = signal<
    { readonly threadId: number; readonly kind: ChatOpenTransition } | undefined
  >(undefined);
  readonly searchOpen = signal(false);
  /** The active mobile home section (`'chats'` = conversation list; `'settings'` / `'profile'` are opened
   *  from the account menu and swap the section content inline). Desktop never reads this. Switching
   *  sections is legacy page chrome only; Settings dialogs own their category state. {@link back} peels a non-chats section
   *  back to `'chats'` before exit. */
  readonly topSection = signal<TopSection>('chats');
  constructor() {
    // Capture the cold-load target before any asynchronous session initializer
    // can flush the URL mirror. This service can exist before AppComponent.
    this.bootstrapNotificationIntent = null;
    if (typeof location !== 'undefined') {
      const match = location.pathname.match(/^\/chat\/([1-9]\d*)$/);
      const threadId = match ? Number(match[1]) : undefined;
      const query = new URLSearchParams(location.search);
      if (
        query.has('notificationSessionId') ||
        query.has('notificationTarget')
      ) {
        const raw = query.get('notificationSessionId') ?? '';
        const sessionId = /^[1-9]\d*$/.test(raw) ? Number(raw) : undefined;
        const rawThread = query.get('threadId');
        const target = parseNotificationTarget({
          kind: query.get('notificationTarget') ?? 'thread',
          threadId:
            rawThread === null
              ? threadId
              : /^[1-9]\d*$/.test(rawThread)
                ? Number(rawThread)
                : undefined,
        });
        const rawSeq = query.get('latestSeq') ?? '';
        const opening = parseNotificationOpening({
          target,
          latestSeq: /^(0|[1-9]\d*)$/.test(rawSeq) ? Number(rawSeq) : undefined,
        });
        if (opening && validThreadNavigationId(sessionId))
          this.bootstrapNotificationIntent = {
            source: 'web',
            id: `bootstrap:${sessionId}:${notificationTargetKey(opening.target)}`,
            sessionId,
            ...opening,
          };
      } else if (validThreadNavigationId(threadId)) {
        this.workspacePage.set({ kind: 'chat', threadId });
      }
    }

    // TODO: Move URL replacement into the shared history scheduler so it cannot
    // race an in-flight traversal. Preserve cold deep links and notification admission.
    // This legacy mirror does not initialize the Home stub or business placeholders.
    // `/chat/N`, or `/` at the list. Gated to the app
    // shell only: page routes (playground, auth, config, forbidden) own their URLs — mirroring here would
    // clobber them (e.g. rewrite `/playground/...` → `/` at boot).
    effect(() => {
      if (typeof location === 'undefined' || typeof history === 'undefined')
        return;
      const p = location.pathname;
      if (p !== '/' && !p.startsWith('/chat/')) return;
      const tid = this.chatThreadId();
      const url = tid === undefined ? '/' : `/chat/${tid}`;
      history.replaceState(history.state, '', url);
    });

    // Logout before HELLO does not change sessionUserId, but must still close cached chat layers.
    inject(SessionLifecycleService)
      .ended$.pipe(takeUntilDestroyed())
      .subscribe(() => this.resetForSessionEnd());

    // Session end clears this environment's view state. It does not make the
    // terminated environment reusable for another login; document recreation is
    // still required. This observer is not a second login/work lifetime owner.
    effect(() => {
      const id = this.userService.sessionUserId();
      if (id === this.prevSessionId) return;
      this.prevSessionId = id;
      if (id === null) this.resetForSessionEnd();
    });
  }

  // --- chat layer ---
  /** `replace` rewrites the active tab. `tab` opens one. `switch` selects an existing tab. */
  readonly chatOpenIntent = signal<'replace' | 'tab' | 'switch'>('replace');
  /** The next conversation-list click. The tab-strip plus sets this to `tab` for one selection. */
  readonly pendingListIntent = signal<'replace' | 'tab'>('replace');
  /** How many chats the wrapper currently has open. Back closes one tab while this is above one. */
  readonly openChatCount = signal(0);
  readonly workspaceTabMode = signal(false);
  /** Bumped when back should close the active tab instead of the whole stage. */
  readonly closeChatRequest = signal(0);
  /** Search parked on a background tab. */
  private readonly threadLayers = new Map<
    number,
    {
      search: boolean;
    }
  >();

  openChat(
    threadId: number,
    options: {
      transition?: ChatOpenTransition;
      latestSeq?: number;
      intent?: 'replace' | 'tab' | 'switch';
    } = {},
  ): boolean {
    const {
      transition = 'standard',
      latestSeq = 0,
      intent = this.workspaceTabMode() ? 'tab' : 'replace',
    } = options;
    this.chatOpenIntent.set(intent);
    this._navigationRevision.update((value) => value + 1);
    const revision = this.navigationRevision();
    const previous = this.chatThreadId();
    if (this.workspaceTabMode()) {
      if (previous !== threadId) {
        if (previous !== undefined) this.stashThreadLayers(previous);
        this.restoreThreadLayers(threadId);
      }
    } else if (previous !== threadId || intent !== 'switch') {
      this.searchOpen.set(false);
      this.threadLayers.clear();
    }
    this.pendingChatTransition.set({ threadId, kind: transition });
    this.workspacePage.set({ kind: 'chat', threadId });
    this.chatOpening.set({ threadId, latestSeq });
    return this.navigationRevision() === revision;
  }
  /** Dismiss descendants without unbinding a warm same-thread message surface. */
  openExternalChat(threadId: number, latestSeq = 0): boolean {
    this.topSection.set('chats');
    return this.openChat(threadId, { latestSeq, intent: 'tab' });
  }

  /** A closed tab drops the layers that belonged to it. */
  discardChatLayers(threadId: number): void {
    if (this.chatThreadId() === threadId) {
      this.searchOpen.set(false);
    }
    this.threadLayers.delete(threadId);
  }

  /** Consume the transition intent exactly once when ChatPane is ready to reveal the requested thread. */
  consumeChatTransition(threadId: number): ChatOpenTransition {
    const pending = this.pendingChatTransition();
    if (pending?.threadId !== threadId) return 'standard';
    this.pendingChatTransition.set(undefined);
    return pending.kind;
  }
  /** Leave the chat → home. Also closes search and clears the pane stack. */
  closeChat(): boolean {
    this._navigationRevision.update((value) => value + 1);
    const revision = this.navigationRevision();
    this.pendingChatTransition.set(undefined);
    const threadId = this.chatThreadId();
    if (this.workspaceTabMode() && threadId !== undefined)
      this.stashThreadLayers(threadId);
    this.workspacePage.set(undefined);
    this.chatOpening.set(undefined);
    this.searchOpen.set(false);
    if (this.workspaceTabMode()) return this.navigationRevision() === revision;
    this.threadLayers.clear();
    return this.navigationRevision() === revision;
  }

  /** Return to the thread list and discard every chat/settings descendant. Cache maintenance uses this
   * before replacing the message database so destroying ChatBox instances cancels their subscriptions and
   * prevents a hidden pane from immediately issuing new reads against the replacement cache. */
  returnToThreadList(): boolean {
    this.topSection.set('chats');
    return this.closeChat();
  }

  // --- in-chat search layer ---
  openSearch(): void {
    this._navigationRevision.update((value) => value + 1);
    this.searchOpen.set(true);
  }
  closeSearch(): void {
    this._navigationRevision.update((value) => value + 1);
    this.searchOpen.set(false);
  }

  /** Switch legacy mobile page chrome, without changing any dialog's category. */
  setTopSection(section: TopSection): void {
    this._navigationRevision.update((value) => value + 1);
    this.topSection.set(section);
  }

  /** Park navigation chrome only. Dialogs remain with their owning panel. */
  private stashThreadLayers(threadId: number): void {
    this.threadLayers.set(threadId, {
      search: this.searchOpen(),
    });
    this.searchOpen.set(false);
  }

  private restoreThreadLayers(threadId: number): void {
    const saved = this.threadLayers.get(threadId);
    this.threadLayers.delete(threadId);
    this.searchOpen.set(saved?.search ?? false);
  }


  /** Leave the compact/medium-only top section when entering or leaving expanded layout. Dialogs, media
   *  overlays, search, and the open chat all have responsive treatments and therefore
   *  survive the breakpoint. Only the inline Profile/Settings section has no expanded-layout mount point. */
  resetAdaptiveTopSection(): void {
    this.topSection.set('chats');
  }

  /** Release navigation state at terminal session end, without dialog results.
   * TODO: Stop history admission and invalidate queued continuations before this
   * reset. Reconcile placeholders before the login replacement; do not admit a
   * new login into this terminated runtime or let a late URL mirror restore a chat. */
  private resetForSessionEnd(): void {
    this.workspaceTabMode.set(false);
    this.threadLayers.clear();
    this.pendingChatTransition.set(undefined);
    this.workspacePage.set(undefined);
    this.chatOpening.set(undefined);
    this.searchOpen.set(false);
    this.topSection.set('chats');
  }

  /** Top-level fallback only. Dialogs and workspace instances own their preceding back layers. */
  back(): boolean {
    this._navigationRevision.update((value) => value + 1);
    // A non-chats mobile section peels back to Chats before exit.
    if (this.topSection() !== 'chats') {
      this.setTopSection('chats');
      return true;
    }
    return false;
  }
}
