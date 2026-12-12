import {
  computed,
  effect,
  inject,
  Injectable,
  signal,
  type Type,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { parseNotificationOpening } from '../../../../shared/notification-opening';
import {
  notificationTargetKey,
  parseNotificationTarget,
} from '../../../../shared/notification-target';
import { GlobalDialogController } from './dialog-controller';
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

export type PaneKind = 'dialog' | 'gallery';

/** Rendering policy for a dialog pane. The root popup owns layout, motion, backdrop, focus, and safe-area
 * behavior for each policy, so individual dialog components only render their content. */
export type DialogPresentation =
  | 'page'
  | 'modal'
  | 'viewer'
  | 'chatbox'
  | 'right';
export type DialogDesktopSize = 'standard' | 'wide';
export type DialogDesktopHeight = 'content' | 'workspace';

/**
 * One entry on the transient pane stack. `component`/`inputs`/`onResult` are dialog-specific (RootPopup
 * renders dialogs via `*ngComponentOutlet`); attachment viewers carry their payload
 * in `payload` and are rendered by a host `@switch` on `kind`.
 */
export interface PaneEntry {
  readonly id: number;
  readonly kind: PaneKind;
  readonly component?: Type<unknown>;
  readonly inputs?: Record<string, unknown>;
  readonly payload?: Record<string, unknown>;
  /** Delivered the close result (dialog) or `undefined` (back/cancel). */
  readonly onResult?: (result: unknown) => void;
  /** Dialog-only rendering policy. Defaults to `page` at the typed DialogService façade. */
  readonly presentation?: DialogPresentation;
  /** Dialog-only desktop card width. Compact layout is controlled solely by `presentation`. */
  readonly desktopSize?: DialogDesktopSize;
  /** Dialog-only desktop height policy. Workspaces provide a definite viewport for internal scrolling. */
  readonly desktopHeight?: DialogDesktopHeight;
  /** Conversation-local dialogs are rendered inside the matching message thread instead of RootPopup. */
  readonly scopeThreadId?: number;
  /** Prevent dismissal by clicking the backdrop or pressing escape. */
  /** This dialog owns the mobile Settings drill-down stack. While it is topmost, back peels a category
   * before closing the dialog itself; dialogs pushed above it still close first as usual. */
  readonly settingsDrilldown?: boolean;
}



/** Workspace navigation and global transient entries. Browser history is mirrored one-way;
 * dialog back decisions belong to the mounted dialog, never to navigation. */
@Injectable({ providedIn: 'root' })
export class NavStateMachineService {
  private readonly userService = inject(UserService);
  private readonly globalDialogs = inject(GlobalDialogController);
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
   *  sections clears settings drill-down (clean slate). {@link back} peels a non-chats section
   *  back to `'chats'` before exit. */
  readonly topSection = signal<TopSection>('chats');
  /** The Settings drill-down stack (mobile settings section). Each entry is an opaque category id; the
   *  settings component owns the id→category mapping, keeping this service decoupled from the category
   *  registry. A STACK so drill-in can be multi-level (root → category → sub-category → …) and {@link back}
   *  pops one level at a time. Mobile-only (desktop Settings is a dialog). */
  readonly settingsCategoryStack = signal<readonly string[]>([]);
  /** The active (topmost) Settings category, or `undefined` at the root list. What readers display. */
  readonly settingsCategoryTop = computed(() => {
    const s = this.settingsCategoryStack();
    return s.length ? s[s.length - 1] : undefined;
  });
  /** Transient pane stack (dialogs + overlays). Top = last entry. */
  readonly paneStack = this.globalDialogs.entries;

  /** Dialog entries projected by the dialog manager for RootPopup. */
  readonly dialogs = computed(() =>
    this.paneStack().filter((p) => p.kind === 'dialog'),
  );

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

    // URL mirror — one-way (state → URL), `replaceState` only (never `push`), so the history stays a
    // single entry and browser-back exits on desktop/PWA. `/chat/N`, or `/` at the list. Gated to the app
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

    // Session-end reset: when the session ends (sessionUserId → null — owner reset on logout / 401-bounce /
    // account switch), drop ALL nav layers so the next account logging into the same live SPA cannot inherit
    // this user's open chat, dialogs or mobile section. Mirrors the session-end effects in the
    // data-layer services (thread-store / folder / message-repository) that key off the same signal — this
    // service owns the in-memory VIEW state and resets it the same way they reset their caches.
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
    if (intent !== 'switch') this.cancelPanes();
    this.pendingChatTransition.set({ threadId, kind: transition });
    this.workspacePage.set({ kind: 'chat', threadId });
    this.chatOpening.set({ threadId, latestSeq });
    return this.navigationRevision() === revision;
  }
  /** Dismiss descendants without unbinding a warm same-thread message surface. */
  openExternalChat(threadId: number, latestSeq = 0): boolean {
    this.settingsCategoryStack.set([]);
    this.topSection.set('chats');
    return this.openChat(threadId, { latestSeq, intent: 'tab' });
  }

  /** A closed tab drops the layers that belonged to it. */
  discardChatLayers(threadId: number): void {
    if (this.chatThreadId() === threadId) {
      this.cancelPanes();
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
    this.cancelPanes();
    if (this.workspaceTabMode()) return this.navigationRevision() === revision;
    this.threadLayers.clear();
    return this.navigationRevision() === revision;
  }

  /** Return to the thread list and discard every chat/settings descendant. Cache maintenance uses this
   * before replacing the message database so destroying ChatBox instances cancels their subscriptions and
   * prevents a hidden pane from immediately issuing new reads against the replacement cache. */
  returnToThreadList(): boolean {
    this.settingsCategoryStack.set([]);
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

  // --- settings section drill-down (mobile) ---
  /** Drill one level deeper into Settings (pushes onto {@link settingsCategoryStack}). Multi-level: root →
   *  category → sub-category → …; {@link back} pops one level at a time. */
  openSettingsCategory(categoryId: string): void {
    this._navigationRevision.update((value) => value + 1);
    this.settingsCategoryStack.update((s) => [...s, categoryId]);
  }

  /** Reset the mobile Settings drill-down when its dialog opens/closes. */
  clearSettingsCategories(): void {
    this.settingsCategoryStack.set([]);
  }

  /** Switch the active mobile section. Clears the settings drill-down so each section starts
   *  clean. */
  setTopSection(section: TopSection): void {
    this._navigationRevision.update((value) => value + 1);
    this.topSection.set(section);
    this.settingsCategoryStack.set([]);
  }

  // --- transient pane layer ---
  /** Push a pane; returns its id (pass to {@link closePane}). */
  pushPane(entry: Omit<PaneEntry, 'id'>): number {
    this._navigationRevision.update((value) => value + 1);
    return this.globalDialogs.openEntry(entry);
  }
  /** Close a pane by id, delivering `result` to its `onResult`. Closing a mid-stack pane also removes
   *  everything above it (nested descendants close with `undefined`). */
  closePane(id: number, result?: unknown): void {
    this._navigationRevision.update((value) => value + 1);
    this.globalDialogs.close(id, result);
  }

  /** Clear the entire pane stack (each onResult gets `undefined` = cancel). Called by openChat/closeChat
   *  so a thread switch or going home dismisses any open dialog/overlay. */
  closeAllPanes(): void {
    this._navigationRevision.update((value) => value + 1);
    this.cancelPanes();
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

  private cancelPanes(): void {
    this.globalDialogs.clear(true);
  }

  /** Leave the compact/medium-only top section when entering or leaving expanded layout. Dialogs, media
   *  overlays, search, and the open chat all have responsive treatments and therefore
   *  survive the breakpoint. Only the inline Profile/Settings section has no expanded-layout mount point. */
  resetAdaptiveTopSection(): void {
    this.settingsCategoryStack.set([]);
    this.topSection.set('chats');
  }

  /** Drop ALL nav layers — including the open chat. Called on session end (logout / 401-bounce / account
   *  switch), where the previous user's chat thread, open dialogs and mobile section must not
   *  survive into the next account's session. Unlike {@link resetAdaptiveTopSection} (which keeps the chat
   *  and responsive overlays across an expanded-layout boundary), this clears the chat too — a session boundary is a
   *  hard reset, and a stale `chatThreadId` would otherwise make the URL-mirror effect above rewrite the
   *  fresh-login `/` back to the previous user's `/chat/N`. */
  private resetForSessionEnd(): void {
    this.workspaceTabMode.set(false);
    this.threadLayers.clear();
    this.closeAllPanes();
    this.pendingChatTransition.set(undefined);
    this.workspacePage.set(undefined);
    this.chatOpening.set(undefined);
    this.searchOpen.set(false);
    this.settingsCategoryStack.set([]);
    this.topSection.set('chats');
  }

  /** Top-level fallback only. Dialogs and workspace instances own their preceding back layers. */
  back(): boolean {
    this._navigationRevision.update((value) => value + 1);
    // A drilled Settings level peels one stack entry (sub-page → its parent; the root entry popping leaves
    // the root list, then the next back falls through to the topSection check).
    if (this.settingsCategoryStack().length > 0) {
      this.settingsCategoryStack.update((s) => s.slice(0, -1));
      return true;
    }
    // A non-chats mobile section peels back to Chats before exit.
    if (this.topSection() !== 'chats') {
      this.setTopSection('chats');
      return true;
    }
    return false;
  }
}
