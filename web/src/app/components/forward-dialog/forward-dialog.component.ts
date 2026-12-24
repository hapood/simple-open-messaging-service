import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  OnDestroy,
  signal,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { finalize, Subscription } from 'rxjs';
import { ConversationService } from '../../services/conversation.service';
import { DialogRef, DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { displayThreadName, type ConversationItem } from '../../services/model';

import { conversationAvatarProfile } from '../../services/avatar-profile-ref';
import { ForwardRecentTargetsService } from '../../services/forward-recent-targets.service';
import { LinkCardGenerationService } from '../../services/link-card-generation.service';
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
import { ContactCardContentComponent } from '../message-cards/contact-card-row/contact-card-content.component';
import { ForwardCardContentComponent } from '../message-cards/forward-row/forward-content.component';
import { LinkCardContentComponent } from '../message-cards/link-card-content/link-card-content.component';
import { linkCardSource } from '../../lib/link-card-display';
import type { ForwardTargets } from '../message-thread/forward-targets';
import { messageCopyLabels } from '../message-thread/message-clipboard.service';
import { messageCopyBody } from '../message-thread/message-copy';
import type { SourceMessage } from '../message-thread/source-message';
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
  readonly sourceSeqs?: readonly number[];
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
    DatePipe,
    LinkCardContentComponent,
    ForwardCardContentComponent,
    ContactCardContentComponent,
    IconComponent,
    PageHeaderComponent,
    SplitButtonComponent,
  ],
  templateUrl: './forward-dialog.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './forward-dialog.component.scss',
})
export class ForwardDialogComponent implements OnDestroy, DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'adaptive',
    width: 800,
    height: 680,
  };

  private readonly dialogRef = inject(DialogRef);

  requestBack(): void { this.close(); }

  readonly AppIconType = AppIconType;
  readonly UserAvatarType = UserAvatarType;
  readonly targets = input<ForwardTargets>();
  readonly draftMessages = input<readonly ForwardMessageItem[]>([], {
    alias: 'messages',
  });
  private readonly preview = signal<{
    targets: ForwardTargets;
    seqs: readonly number[];
    rows?: readonly SourceMessage[];
  } | null>(null);
  readonly previewStatus = computed(() => {
    const targets = this.targets();
    if (!targets) return 'ready';
    const preview = this.preview();
    if (preview?.targets !== targets) return 'loading';
    if (!preview.seqs.length) return 'unavailable';
    if (!preview.rows) return 'loading';
    return preview.rows.length === preview.seqs.length ? 'ready' : 'error';
  });
  readonly messages = computed<readonly ForwardMessageItem[]>(() => {
    if (!this.targets()) return this.draftMessages();
    if (this.previewStatus() !== 'ready') return [];
    const labels = messageCopyLabels(this.transloco);
    return (this.preview()?.rows ?? []).map((original) => ({
      id: original.seq,
      name: original.creator.account,
      summary: messageCopyBody(original, labels),
      original,
    }));
  });
  readonly recordKind = input<ForwardRecordKind>('chat');
  readonly kind = input<ForwardDialogKind>('HISTORY_FORWARD');
  readonly sharedText = input('');
  readonly searchText = signal('');
  readonly selectedThreadIds = signal<ReadonlySet<number>>(new Set());
  readonly recentThreadIds = signal<readonly number[]>([]);
  readonly selectedForwardMode = signal<ForwardMode>('HISTORY');
  private readonly conversations = inject(ConversationService);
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
  readonly linkCardSource = linkCardSource;
  readonly canConfirm = computed(() => {
    if (this.selectedCount() === 0 || this.previewStatus() !== 'ready')
      return false;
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
  readonly directPreview = computed(() => {
    const item = this.messages()[0];
    const self = this.sessionState.account();
    if (!item || !self) return null;
    const { original, summary } = item;
    return {
      original,
      summary,
      sender: this.user.sessionProfile()?.name || self.account,
      createdAt: 'createdAt' in original ? original.createdAt : null,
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

  private readonly availableConversations = computed(() =>
    this.conversations.items().filter((item) => item.visible),
  );

  constructor() {
    effect((onCleanup) => {
      const targets = this.targets();
      if (!targets) return;
      const controller = new AbortController();
      onCleanup(() => controller.abort());
      const signal = AbortSignal.any([
        controller.signal,
        targets.signal,
        this.dialogRef.signal,
      ]);
      if (signal.aborted) {
        this.preview.set({ targets, seqs: [] });
        return;
      }
      this.preview.set({ targets, seqs: targets.seqs });
      const subscription = targets.tombs.subscribe((tombs) => {
        this.preview.update(
          (current) =>
            current && {
              targets,
              seqs: current.seqs.filter((seq) => !tombs.has(seq)),
              rows: current.rows?.filter((row) => !tombs.has(row.seq)),
            },
        );
      });
      signal.addEventListener(
        'abort',
        () => {
          subscription.unsubscribe();
          this.preview.set({ targets, seqs: [] });
        },
        { once: true },
      );
      void this.loadPreview(targets, signal);
    });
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

  private async loadPreview(
    targets: ForwardTargets,
    signal: AbortSignal,
  ): Promise<void> {
    let rows: readonly SourceMessage[];
    try {
      rows = await targets.read(signal);
    } catch {
      rows = [];
    }
    if (signal.aborted) return;
    const bySeq = new Map(
      rows
        .filter((row) => row.threadId === targets.threadId && !row.isDeleted)
        .map((row) => [row.seq, row]),
    );
    // Join against the surviving request, never against response order or preview IDs.
    this.preview.update(
      (current) =>
        current && {
          ...current,
          rows: current.seqs
            .map((seq) => bySeq.get(seq))
            .filter((row) => row !== undefined),
        },
    );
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

  confirm(): void {
    const mode = this.effectiveForwardMode();
    if (!this.canConfirm()) return;
    const threadIds = [...this.selectedThreadIds()];
    this.rememberRecentThreadIds(threadIds);
    const generation = this.generation();
    this.dialogRef.close({
      threadIds,
      messages: this.targets() ? [] : this.draftMessages(),
      ...(this.targets() ? { sourceSeqs: this.preview()?.seqs } : {}),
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

  private rememberRecentThreadIds(threadIds: readonly number[]): void {
    this.recentRemembered = true;
    void this.recentTargets.remember(threadIds, this.recentScope);
  }
}
