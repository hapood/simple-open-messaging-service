import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  forwardRef,
  inject,
  input,
  OnDestroy,
  signal,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { finalize, Subscription } from 'rxjs';
import { ConversationListService } from '../../services/conversation-list.service';
import { DIALOG_REF, DialogLifecycle } from '../../services/dialog-lifecycle';
import {
  displayThreadName,
  messageCreatorKey,
  type ConversationItem,
} from '../../services/model';

import { conversationAvatarProfile } from '../../services/avatar-profile-ref';
import { ForwardRecentTargetsService } from '../../services/forward-recent-targets.service';
import {
  LinkCardGenerationService,
  type LinkCardContent,
} from '../../services/link-card-generation.service';
import { LinkCardService } from '../../services/link-card.service';
import { SessionLifecycleService } from '../../services/session-lifecycle.service';
import { SessionStateService } from '../../services/session-state.service';
import { UserService } from '../../services/user.service';
import {
  ForwardMessageCardComponent,
  type ForwardMessageItem,
  type ForwardRecordKind,
} from '../forward-message-card/forward-message-card.component';
import { AppIconType, IconComponent } from '../icon/icon.component';
import type { ChatMsgData } from '../message-cards/chat-item';
import { ContactCardRowComponent } from '../message-cards/contact-card-row/contact-card-row.component';
import { FileRowComponent } from '../message-cards/file-row/file-row.component';
import { ForwardRowComponent } from '../message-cards/forward-row/forward-row.component';
import { LinkRowComponent } from '../message-cards/link-row/link-row.component';
import { MediaRowComponent } from '../message-cards/media-row/media-row.component';
import { TextRowComponent } from '../message-cards/text-row/text-row.component';
import { PageHeaderComponent } from '../page-header/page-header.component';
import {
  SplitButtonComponent,
  type SplitButtonOption,
} from '../split-button/split-button.component';
import { ThreadSearchInputComponent } from '../thread-search-input/thread-search-input.component';
import {
  conversationAvatarAccount,
  conversationAvatarNamespaceId,
  conversationAvatarType,
} from '../user-avatar/conversation-avatar.util';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import { UserAvatarType } from '../user-avatar/model';

export type ForwardMode = 'DIRECT' | 'HISTORY';
export type ForwardDialogKind =
  | 'DIRECT_FORWARD'
  | 'HISTORY_FORWARD'
  | 'CHAT_CARD'
  | 'NATIVE_SHARE';

export interface ForwardDialogResult {
  readonly threadIds: readonly number[];
  readonly messages: readonly ForwardMessageItem[];
  readonly mode: ForwardMode;
  readonly nativeShare?:
    | { readonly kind: 'link'; readonly generationId: string }
    | { readonly kind: 'text'; readonly text: string };
}

@Component({
  selector: 'app-forward-dialog',
  standalone: true,
  imports: [
    ForwardMessageCardComponent,
    ThreadSearchInputComponent,
    TranslocoPipe,
    DemandAvatarComponent,
    // TextRowComponent opens dialogs through DialogService. DialogService also registers this
    // forwarding dialog, so defer resolving the row until the module cycle has initialized.
    forwardRef(() => TextRowComponent),
    MediaRowComponent,
    FileRowComponent,
    LinkRowComponent,
    ForwardRowComponent,
    ContactCardRowComponent,
    IconComponent,
    PageHeaderComponent,
    SplitButtonComponent,
  ],
  templateUrl: './forward-dialog.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './forward-dialog.component.scss',
})
export class ForwardDialogComponent implements OnDestroy, DialogLifecycle {
  private readonly dialogRef = inject(DIALOG_REF);

  requestBack(): void {
    this.dialogRef.close();
  }

  readonly AppIconType = AppIconType;
  readonly UserAvatarType = UserAvatarType;
  readonly sourceMessages = input<readonly { readonly threadId: number; readonly seq: number }[]>([]);
  // TODO: Forward UI owns summary loading/generation from source coordinates,
  // never caller-supplied display summaries. Add a backend query for an explicit
  // set of message seqs, and a source capability that combines repository cache
  // reads with backend retrieval for unresolved targets. Sparse target results
  // must not claim surrounding history coverage. Subscribe to committed tombs
  // before loading, suppress tombed in-flight results, and update previews and
  // forwarding eligibility when later tombs arrive. Cancel this consumer on close.
  // Keep missing/deleted/error outcomes explicit; preview IDs are not send identity.
  readonly messages = input<readonly ForwardMessageItem[]>([]);
  readonly recordKind = input<ForwardRecordKind>('chat');
  readonly kind = input<ForwardDialogKind>('HISTORY_FORWARD');
  readonly sharedText = input('');
  readonly searchText = signal('');
  readonly selectedThreadIds = signal<ReadonlySet<number>>(new Set());
  readonly recentThreadIds = signal<readonly number[]>([]);
  readonly selectedForwardMode = signal<ForwardMode>('HISTORY');
  private readonly conversations = inject(ConversationListService);
  private readonly user = inject(UserService);
  private readonly sessionState = inject(SessionStateService);
  private readonly recentTargets = inject(ForwardRecentTargetsService);
  private readonly lifecycle = inject(SessionLifecycleService);
  private readonly recentScope = this.lifecycle.capture();
  private destroyed = false;
  private readonly linkCards = inject(LinkCardService);
  private readonly generations = inject(LinkCardGenerationService);
  private readonly transloco = inject(TranslocoService);
  private readonly generationId = signal<string | null>(null);
  readonly shareMode = signal<'link' | 'text'>('link');
  readonly generationStarting = signal(false);
  private generationStartedFor = '';
  private recentRemembered = false;

  readonly sharedUrl = computed(() =>
    this.linkCards.firstUrl(this.sharedText()),
  );
  readonly generation = computed(() => {
    const id = this.generationId();
    return id ? this.generations.state(id)() : undefined;
  });
  readonly generationStatus = computed(() =>
    this.generationStarting()
      ? 'pending'
      : (this.generation()?.status ?? 'failed'),
  );
  readonly shareLinkMessage = computed<ChatMsgData | null>(() => {
    const content = this.generation()?.content;
    if (!content) return null;
    return this.previewLinkMessage(content);
  });
  readonly canConfirm = computed(() => {
    if (this.selectedCount() === 0) return false;
    if (this.kind() !== 'NATIVE_SHARE') return true;
    if (this.shareMode() === 'text') return Boolean(this.sharedText().trim());
    return Boolean(
      this.generationStatus() === 'succeeded' && this.generation()?.content,
    );
  });

  readonly filteredConversations = computed(() => {
    const query = this.searchText().trim().toLocaleLowerCase();
    const items = this.availableConversations();
    if (!query) return items;
    return items.filter((item) =>
      displayThreadName(item).toLocaleLowerCase().includes(query),
    );
  });
  readonly recentConversations = computed(() => {
    const byId = new Map(
      this.availableConversations().map((item) => [item.threadId, item]),
    );
    return this.recentThreadIds()
      .map((id) => byId.get(id))
      .filter((item): item is ConversationItem => item !== undefined)
      .slice(0, 6);
  });

  readonly selectedCount = computed(() => this.selectedThreadIds().size);
  readonly selectedConversations = computed(() => {
    const selected = this.selectedThreadIds();
    return this.availableConversations().filter((item) =>
      selected.has(item.threadId),
    );
  });
  readonly displayName = displayThreadName;
  readonly avatarType = conversationAvatarType;
  readonly avatarAccount = conversationAvatarAccount;
  readonly avatarNamespaceId = conversationAvatarNamespaceId;
  readonly avatarProfile = conversationAvatarProfile;
  readonly directPreviewMessage = computed<ChatMsgData | null>(() => {
    const original = this.messages()[0]?.original;
    if (!original) return null;
    if (original.type === 'system') return original;
    const self = this.sessionState.account();
    if (!self) return null;
    return {
      ...original,
      isSelf: true,
      name: this.user.sessionProfile()?.name || self.account,
      quote: undefined,
    };
  });
  readonly remainingDirectMessageCount = computed(() =>
    Math.max(0, this.messages().length - 1),
  );
  readonly selfProfile = this.user.sessionProfile.asReadonly();
  readonly selfAccount = this.sessionState.account;

  readonly selectedForwardModeLabel = computed(() =>
    this.transloco.translate(
      this.selectedForwardMode() === 'DIRECT'
        ? 'forward.direct'
        : 'forward.merged',
    ),
  );
  readonly effectiveForwardMode = computed<ForwardMode>(() => {
    switch (this.kind()) {
      case 'DIRECT_FORWARD':
      case 'CHAT_CARD':
      case 'NATIVE_SHARE':
        return 'DIRECT';
      case 'HISTORY_FORWARD':
        return this.selectedForwardMode();
    }
  });

  private readonly availableConversations = this.conversations.items;

  constructor() {
    void this.recentTargets.read(this.recentScope).then((ids) => {
      if (
        !this.destroyed &&
        !this.recentRemembered &&
        this.lifecycle.isCurrent(this.recentScope)
      )
        this.recentThreadIds.set(ids);
    });
    effect(() => {
      if (this.kind() !== 'NATIVE_SHARE') return;
      const url = this.sharedUrl();
      if (!url) {
        this.shareMode.set('text');
        return;
      }
      if (this.generationStartedFor === url) return;
      this.generationStartedFor = url;
      void this.beginGeneration(url);
    });
  }

  setSearchText(value: string): void {
    this.searchText.set(value);
  }

  toggleConversation(item: ConversationItem): void {
    const next = new Set(this.selectedThreadIds());
    if (next.has(item.threadId)) next.delete(item.threadId);
    else next.add(item.threadId);
    this.selectedThreadIds.set(next);
  }

  removeConversation(item: ConversationItem): void {
    const next = new Set(this.selectedThreadIds());
    next.delete(item.threadId);
    this.selectedThreadIds.set(next);
  }

  close(): void {
    this.dialogRef.close();
  }

  confirm(mode: ForwardMode = this.effectiveForwardMode()): void {
    if (!this.canConfirm()) return;
    const threadIds = [...this.selectedThreadIds()];
    this.rememberRecentThreadIds(threadIds);
    const generation = this.generation();
    this.dialogRef.close({
      threadIds,
      messages: this.messages(),
      mode,
      ...(this.kind() === 'NATIVE_SHARE'
        ? {
            nativeShare:
              this.shareMode() === 'link' && generation
                ? {
                    kind: 'link' as const,
                    generationId: generation.generationId,
                  }
                : { kind: 'text' as const, text: this.sharedText() },
          }
        : {}),
    } satisfies ForwardDialogResult);
  }

  forwardModeOptions(): readonly SplitButtonOption<ForwardMode>[] {
    return [
      {
        label: this.transloco.translate('forward.direct'),
        value: 'DIRECT',
      },
      {
        label: this.transloco.translate('forward.merged'),
        value: 'HISTORY',
      },
    ];
  }

  selectForwardMode(mode: ForwardMode): void {
    this.selectedForwardMode.set(mode);
  }

  private generationRequest?: Subscription;

  private beginGeneration(url: string, generationId?: string): void {
    this.shareMode.set('link');
    this.generationStarting.set(true);
    this.generationRequest?.unsubscribe();
    this.generationRequest = this.generations
      .begin$(url, this.sharedText(), generationId)
      .pipe(finalize(() => this.generationStarting.set(false)))
      .subscribe({
        next: (state) => this.generationId.set(state.generationId),
        error: () => {
          if (!generationId) this.generationId.set(null);
        },
      });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.generationRequest?.unsubscribe();
    this.generationRequest = undefined;
  }

  private previewLinkMessage(content: LinkCardContent): ChatMsgData {
    return {
      type: 'msg',
      msgId: 0,
      creator: this.selfCreatorKey(),
      isSelf: true,
      name: this.sessionState.account()?.account ?? '',
      text: JSON.stringify(content),
      time: '',
      contentType: 'LINK',
      images: null,
      file: null,
      createdAtMs: Date.now(),
    };
  }

  private selfCreatorKey(): string {
    const self = this.sessionState.account();
    if (!self) throw new Error('session account is required to forward');
    return messageCreatorKey({
      account: self.account,
      namespaceId: self.namespaceId,
    });
  }

  private rememberRecentThreadIds(threadIds: readonly number[]): void {
    this.recentRemembered = true;
    void this.recentTargets.remember(threadIds, this.recentScope);
  }
}
