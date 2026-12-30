import {
  CdkFixedSizeVirtualScroll,
  CdkVirtualForOf,
  CdkVirtualScrollViewport,
} from '@angular/cdk/scrolling';
import { AsyncPipe } from '@angular/common';
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  EventEmitter,
  inject,
  input,
  OnInit,
  Output,
  signal,
  untracked,
  viewChild,
  viewChildren,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { NamespaceDomainPipe } from '../../pipes/namespace-domain.pipe';
import { conversationAvatarProfile } from '../../services/avatar-profile-ref';
import { ConversationService } from '../../services/conversation.service';
import { ConversationLoadStatus } from '../../services/conversation-load-status';
import { ChatboxActivationService } from '../../services/chatbox-activation.service';
import { LanguageService } from '../../services/language.service';
import { ConversationItem, displayThreadName } from '../../services/model';
import { SendingTaskPresentation } from '../../services/sending-task-presentation.service';
import { EmptyStateComponent } from '../empty-state/empty-state.component';
import { formatListTime } from '../message-cards/date-format';
import {
  conversationAvatarAccount,
  conversationAvatarNamespaceId,
  conversationAvatarType,
} from '../user-avatar/conversation-avatar.util';
import { UserAvatarType } from '../user-avatar/model';
import { previewPresentation } from './preview-presentation';
import { ThreadListItemComponent } from './thread-list-item.component';

import { ComposerDraftService } from '../../services/composer-draft.service';
import { hasUnreadGroupJoinRequests } from '../../services/group-join-request-state';

const THREAD_ROW_HEIGHT = 72;

/**
 * Conversation list view over committed conversation facts. Visibility, local
 * search and transient animation ordering are presentation concerns; active
 * selection belongs to the chatbox activation owner.
 */
@Component({
  selector: 'app-thread-list',
  imports: [
    NamespaceDomainPipe,
    AsyncPipe,
    EmptyStateComponent,
    TranslocoPipe,
    ThreadListItemComponent,
    CdkVirtualScrollViewport,
    CdkVirtualForOf,
    CdkFixedSizeVirtualScroll,
  ],
  templateUrl: './thread-list.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './thread-list.component.scss',
})
export class ThreadListComponent implements OnInit {
  readonly sendingTasks = inject(SendingTaskPresentation);
  readonly UserAvatarType = UserAvatarType;
  /** local name search; '' = no filter. */
  readonly searchText = input('');
  /** Freeze DOM projection while a covering slide animation is in flight. */
  readonly suppressUpdates = input(false);

  private readonly convList = inject(ConversationService);

  private readonly transloco = inject(TranslocoService);
  private readonly language = inject(LanguageService);
  private readonly viewport = viewChild(CdkVirtualScrollViewport);
  private readonly rows = viewChildren(ThreadListItemComponent);
  readonly rowHeight = THREAD_ROW_HEIGHT;
  readonly trackThread = (_index: number, thread: ConversationItem) =>
    thread.threadId;
  readonly composerDrafts = inject(ComposerDraftService);

  private previousItems: ConversationItem[] = [];
  private readonly heldPins = signal(new Map<number, number>());
  readonly pinExitTokens = signal(new Map<number, number>());
  private nextPinExitToken = 0;
  private readonly pendingFocus = signal<number | null>(null);
  private readonly renderedRange = signal({ start: 0, end: 0 });
  private readonly viewportScroll = signal(0);
  private frozenState?: {
    items: ConversationItem[];
    status: ConversationLoadStatus;
    error: string;
    activeThreadId: number | undefined;
    drafts: Map<number, string>;
    tasks: Map<
      number,
      {
        messageCount: number;
        uploadCount: number;
        failedCount: number;
        unavailable: boolean;
      }
    >;
  };

  constructor() {
    effect(() => {
      if (this.suppressUpdates()) {
        if (!this.frozenState) {
          const liveItems = untracked(this.liveItems);
          const drafts = new Map<number, string>();
          const tasks = new Map<
            number,
            {
              messageCount: number;
              uploadCount: number;
              failedCount: number;
              unavailable: boolean;
            }
          >();
          untracked(() => {
            for (const item of liveItems) {
              const draft = this.composerDrafts.displayText(item.threadId);
              if (draft) drafts.set(item.threadId, draft);
              const task = this.sendingTasks.forThread(item.threadId);
              tasks.set(item.threadId, {
                messageCount: task.messageCount,
                uploadCount: task.uploadCount,
                failedCount: task.failedCount,
                unavailable: task.unavailable,
              });
            }
          });
          this.frozenState = {
            items: liveItems,
            status: untracked(this.convList.status),
            error: untracked(this.convList.error),
            activeThreadId: untracked(this.liveActiveThreadId),
            drafts,
            tasks,
          };
        }
      } else {
        this.frozenState = undefined;
      }
    });
    effect(() => {
      if (this.suppressUpdates()) return;
      const items = this.items();
      const query = this.searchText().trim().toLowerCase();
      const viewportElement = untracked(() => this.viewport())?.elementRef
        .nativeElement;
      const viewportRect = viewportElement?.getBoundingClientRect();
      const visibleIds = new Set(
        Array.from(
          untracked(() =>
            this.viewport(),
          )?.elementRef.nativeElement.querySelectorAll<HTMLElement>(
            '[data-thread-id]',
          ) ?? [],
        )
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return (
              viewportRect &&
              rect.bottom > viewportRect.top &&
              rect.top < viewportRect.bottom
            );
          })
          .map((element) => Number(element.dataset['threadId'])),
      );
      const currentById = new Map(items.map((item) => [item.threadId, item]));
      const originalHeld = untracked(this.heldPins);
      const held = new Map(originalHeld);
      // A second unpin must retain its displayed slot, not its index in the
      // canonical order that already moved earlier, still-exiting pins.
      const previousPresentation = this.withPinHolds(
        this.previousItems,
        originalHeld,
      );
      for (const [index, previous] of previousPresentation.entries()) {
        const current = currentById.get(previous.threadId);
        if (
          previous.pinned &&
          current &&
          !current.pinned &&
          visibleIds.has(current.threadId) &&
          (!query ||
            displayThreadName(current).toLowerCase().includes(query)) &&
          !matchMedia('(prefers-reduced-motion: reduce)').matches
        ) {
          held.set(current.threadId, index);
          const token = ++this.nextPinExitToken;
          this.pinExitTokens.update((tokens) =>
            new Map(tokens).set(current.threadId, token),
          );
          // The badge completion owns release; viewport/filter cleanup handles
          // exits that cease to be visible without racing the animation clock.
        }
      }
      for (const id of held.keys()) {
        const item = currentById.get(id);
        if (
          !item ||
          item.pinned ||
          !visibleIds.has(id) ||
          (query && !displayThreadName(item).toLowerCase().includes(query))
        ) {
          held.delete(id);
          this.pinExitTokens.update((tokens) => {
            const next = new Map(tokens);
            next.delete(id);
            return next;
          });
        }
      }
      this.previousItems = items;
      if (
        held.size !== originalHeld.size ||
        [...held].some(([id, index]) => originalHeld.get(id) !== index)
      )
        this.heldPins.set(held);
    });
    afterRenderEffect(() => {
      this.renderedRange();
      this.viewportScroll();
      this.rows();
      const held = this.heldPins();
      const viewport = this.viewport()?.elementRef.nativeElement;
      const bounds = viewport?.getBoundingClientRect();
      for (const id of held.keys()) {
        const row = viewport?.querySelector<HTMLElement>(
          `[data-thread-id="${id}"]`,
        );
        const rect = row?.getBoundingClientRect();
        if (
          !rect ||
          !bounds ||
          rect.bottom <= bounds.top ||
          rect.top >= bounds.bottom
        )
          untracked(() => this.releasePin(id));
      }
    });
    afterRenderEffect(() => {
      this.searchText();
      this.viewport()?.scrollToIndex(0);
      this.pendingFocus.set(null);
    });
    afterRenderEffect((onCleanup) => {
      const viewport = this.viewport();
      if (!viewport) return;
      // CDK observes window resize; panel resize and hidden-to-visible layout
      // changes also need a viewport check. CDK owns all range geometry.
      const observer = new ResizeObserver(() => viewport.checkViewportSize());
      observer.observe(viewport.elementRef.nativeElement);
      const subscription = viewport.renderedRangeStream.subscribe((range) =>
        this.renderedRange.set(range),
      );
      this.renderedRange.set(viewport.getRenderedRange());
      const scrollSubscription = viewport
        .elementScrolled()
        .subscribe(() => this.viewportScroll.update((value) => value + 1));
      onCleanup(() => {
        scrollSubscription.unsubscribe();
        observer.disconnect();
        subscription.unsubscribe();
      });
    });
    // Scroll events update CDK's range asynchronously. Keep the request until
    // that range is committed, rather than consuming it on the first render.
    afterRenderEffect(() => {
      const focus = this.pendingFocus();
      if (focus === null) return;
      const index = this.rowIndices().get(focus);
      if (index === undefined) {
        this.pendingFocus.set(null);
        return;
      }
      const range = this.renderedRange();
      this.rows();
      if (index < range.start || index >= range.end) return;
      const row =
        this.viewport()?.elementRef.nativeElement.querySelector<HTMLElement>(
          `[data-thread-id="${focus}"]`,
        );
      if (row) {
        row.focus({ preventScroll: true });
        this.pendingFocus.set(null);
      }
    });
  }

  private readonly liveItems = computed(() =>
    this.convList.items().filter((item) => item.visible),
  );
  readonly items = computed(() =>
    this.suppressUpdates() && this.frozenState
      ? this.frozenState.items
      : this.liveItems(),
  );
  readonly status = computed(() =>
    this.suppressUpdates() && this.frozenState
      ? this.frozenState.status
      : this.convList.status(),
  );
  readonly errorMsg = computed(() =>
    this.suppressUpdates() && this.frozenState
      ? this.frozenState.error
      : this.convList.error(),
  );
  private readonly liveActiveThreadId = inject(ChatboxActivationService).activeThreadId;
  readonly activeThreadId = computed(() =>
    this.suppressUpdates() && this.frozenState
      ? this.frozenState.activeThreadId
      : this.liveActiveThreadId(),
  );
  /** exposes the enum to the template's @switch */
  readonly LoadStatus: typeof ConversationLoadStatus = ConversationLoadStatus;

  /** View model after applying the local search filter. */
  readonly filteredThreadList = computed(() => {
    const q = this.searchText().trim().toLowerCase();
    const items = this.withPinHolds(this.items(), this.heldPins());
    return items.filter((t) => {
      if (q) {
        const name = displayThreadName(t);
        if (!name.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  });

  /** Apply transient holds identically when rendering and capturing the next exit. */
  private withPinHolds(
    canonical: readonly ConversationItem[],
    holds: ReadonlyMap<number, number>,
  ): ConversationItem[] {
    const items = [...canonical];
    for (const [id, index] of [...holds].sort((a, b) => a[1] - b[1])) {
      const current = items.findIndex((item) => item.threadId === id);
      if (current >= 0)
        items.splice(
          Math.min(index, items.length - 1),
          0,
          ...items.splice(current, 1),
        );
    }
    return items;
  }

  private readonly rowIndices = computed(
    () =>
      new Map(
        this.filteredThreadList().map((item, index) => [item.threadId, index]),
      ),
  );

  releasePin(
    threadId: number,
    token = this.pinExitTokens().get(threadId),
  ): void {
    if (token !== this.pinExitTokens().get(threadId)) return;
    this.pinExitTokens.update((tokens) => {
      const next = new Map(tokens);
      next.delete(threadId);
      return next;
    });
    this.heldPins.update((held) => {
      const next = new Map(held);
      next.delete(threadId);
      return next;
    });
  }

  presentedUnread(thread: ConversationItem): number {
    return thread.unreadCount;
  }

  /** Arrow navigation can reach rows beyond the mounted window; native Enter,
   * Space and Tab behavior remains on the actual conversation buttons. */
  onRowKeydown(event: KeyboardEvent, threadId: number): void {
    const index = this.rowIndices().get(threadId);
    const viewport = this.viewport();
    const items = this.filteredThreadList();
    if (index === undefined || !viewport || !items.length) return;
    let target: number;
    switch (event.key) {
      case 'ArrowDown':
        target = Math.min(index + 1, items.length - 1);
        break;
      case 'ArrowUp':
        target = Math.max(index - 1, 0);
        break;
      case 'Home':
        target = 0;
        break;
      case 'End':
        target = items.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const top = target * THREAD_ROW_HEIGHT;
    const height = viewport.getViewportSize();
    const current = viewport.measureScrollOffset();
    const offset =
      top < current
        ? top
        : top + THREAD_ROW_HEIGHT > current + height
          ? top + THREAD_ROW_HEIGHT - height
          : current;
    this.pendingFocus.set(items[target].threadId);
    viewport.scrollToOffset(offset);
  }

  /** A search term is set but the filter yields nothing → "no search results" state (distinct from the true
   *  empty state; carries no CTA). */
  readonly isSearchEmpty = computed(
    () =>
      this.searchText().trim().length > 0 &&
      this.filteredThreadList().length === 0,
  );

  @Output() onSelect = new EventEmitter<ConversationItem>();

  /** Display name for a thread — alias overrides the real name. */
  displayName(t: ConversationItem): string {
    return displayThreadName(t);
  }

  previewText(t: ConversationItem): string {
    this.language.lang();
    return previewPresentation(
      t.unreadCount,
      t.lastMessagePreview,
      (key, params) => this.transloco.translate(key, params),
      t.lastMessageStatus,
    );
  }

  /** Conversation-list timestamp; reads the language signal so it re-evaluates on a language switch. */
  fmtTime = (ms: number | null | undefined): string => {
    this.language.lang();
    return formatListTime(ms, this.transloco);
  };

  draftText(t: ConversationItem): string {
    if (this.suppressUpdates() && this.frozenState) {
      return this.frozenState.drafts.get(t.threadId) ?? '';
    }
    return this.composerDrafts.displayText(t.threadId);
  }

  tasksForThread(threadId: number): {
    messageCount: number;
    uploadCount: number;
    failedCount: number;
    unavailable: boolean;
  } {
    if (this.suppressUpdates() && this.frozenState) {
      return (
        this.frozenState.tasks.get(threadId) ?? {
          messageCount: 0,
          uploadCount: 0,
          failedCount: 0,
          unavailable: false,
        }
      );
    }
    return this.sendingTasks.forThread(threadId);
  }

  hasDraft(t: ConversationItem): boolean {
    return !!this.draftText(t);
  }

  hasUnreadJoinRequests(t: ConversationItem): boolean {
    return t.type === 'GROUP' && hasUnreadGroupJoinRequests(t);
  }

  // Conversation→avatar derivation lives in the shared conversation-avatar util (single source of truth,
  // shared with the empty-thread hero). These delegate to it so the logic is not duplicated across surfaces.
  avatarType(t: ConversationItem): UserAvatarType {
    return conversationAvatarType(t);
  }

  avatarAccount(t: ConversationItem): string {
    return conversationAvatarAccount(t);
  }

  readonly avatarProfile = conversationAvatarProfile;

  readonly avatarNamespaceId = conversationAvatarNamespaceId;

  /** One concise announcement for screen readers; visible badges/icons remain aria-hidden to avoid repetition. */
  accessibleLabel(t: ConversationItem, domain: string | null = null): string {
    const parts = [
      this.displayName(t),
      domain,
      t.blocked ? this.transloco.translate('threadList.blocked') : null,
      this.fmtTime(t.lastMessageAt),
    ];
    const unread = this.presentedUnread(t);
    if (unread === -1)
      parts.push(this.transloco.translate('threadList.syncing'));
    if (unread > 0) {
      parts.push(
        this.transloco.translate('threadList.unreadCount', { count: unread }),
      );
    }
    if (this.hasUnreadJoinRequests(t))
      parts.push(this.transloco.translate('group.joinRequests'));
    if (t.muted && !t.blocked)
      parts.push(this.transloco.translate('threadList.muted'));
    if (t.pinned) parts.push(this.transloco.translate('threadList.pinned'));
    return [...new Set(parts.filter(Boolean))].join(', ');
  }

  genThreadList() {
    // Initialization is idempotent; later changes arrive through committed feeds.
    // The domain ends the data lifetime and reports initialization failures.
    void this.convList.load().catch(() => {});
  }

  onUsrTrdClick(userMsgTrd: ConversationItem) {
    this.onSelect.emit(userMsgTrd);
  }

  ngOnInit() {
    // Load only if we don't already have data (the store is shared across layout switches).
    if (
      this.status() === ConversationLoadStatus.LOADING &&
      this.items().length === 0
    )
      this.genThreadList();
  }
}
