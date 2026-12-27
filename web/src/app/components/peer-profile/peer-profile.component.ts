import { finalize } from 'rxjs';
import { abortWork } from '../../services/session/abort-work';
import { AsyncPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { FocusedInputRevealDirective } from '../../directives/focused-input-reveal.directive';
import { NamespaceDomainPipe } from '../../pipes/namespace-domain.pipe';
import { conversationAvatarProfile } from '../../services/avatar-profile-ref';
import { translateBizResult } from '../../services/biz-code';
import { ContactCardShareService } from '../../services/contact-card-share.service';
import { ConversationService } from '../../services/conversation.service';
import { PopupType } from '../../services/dialog-contracts';
import { DialogRef } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { DialogService } from '../../services/dialog.service';
import { ConversationItem } from '../../services/model';
import { NavStateMachineService } from '../../services/nav-state.service';
import { ToastService } from '../../services/toast.service';
import { RelationshipService } from '../../services/relationship.service';
import { AppIconType, IconComponent } from '../icon/icon.component';
import { PageHeaderComponent } from '../page-header/page-header.component';
import { ThreadAliasEditorComponent } from '../thread-alias-editor/thread-alias-editor.component';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import { UserAvatarType } from '../user-avatar/model';

/**
 * P2P (friend) profile panel — rendered in the `aside` auxiliary outlet (`chat/:threadId/(aside:profile)`).
 * Resolves its conversation from the parent route's `:threadId` + the shared list (no input binding
 * needed — the aside child route carries no params of its own). It is the complete P2P details surface:
 * conversation actions follow the identity section, while relationship and destructive actions remain
 * visually separated below them.
 */
@Component({
  selector: 'app-peer-profile',
  imports: [
    AsyncPipe,
    NamespaceDomainPipe,
    DemandAvatarComponent,
    TranslocoPipe,
    ThreadAliasEditorComponent,
    MatCardModule,
    MatButtonModule,
    MatSlideToggleModule,
    IconComponent,
    PageHeaderComponent,
    FocusedInputRevealDirective,
  ],
  template: `
    <div class="panel">
      <app-page-header [title]="'profile.title' | transloco" (back)="goBack()">
        @if (!nonFriend()) {
          <button
            pageHeaderAction
            class="share-action"
            type="button"
            (click)="shareContact()"
            [attr.aria-label]="'profile.shareCardAria' | transloco"
            [title]="'profile.shareCardAria' | transloco"
          >
            <app-icon
              [type]="AppIconType.SHARE"
              [style]="{ width: '18px', height: '18px' }"
            />
            <span>{{ 'profile.share' | transloco }}</span>
          </button>
        }
      </app-page-header>

      <div class="body" appFocusedInputReveal>
        @if (peer(); as identity) {
          <div class="identity">
            <span class="profile-avatar">
              <app-demand-avatar
                [type]="UserAvatarType.OTHER"
                [name]="identity.profile.name"
                [account]="identity.account"
                [profile]="peerProfileRef()"
                [domainSource]="{
                  type: 'namespace',
                  namespaceId: identity.publisherNamespaceId,
                }"
              />
            </span>
          </div>
        }

        <mat-card appearance="outlined" class="peer-profile-card">
          @let domain = peer()?.publisherNamespaceId | namespaceDomain | async;
          <div class="profile-meta">
            {{ peer()?.account }}{{ domain ? '@' + domain : '' }}
          </div>
          <div class="peer-profile-row">
            <span class="profile-copy">
              <strong>{{ conversation().displayName }}</strong>
              <span class="description">{{
                peer()?.profile?.bio || ('friend.noBio' | transloco)
              }}</span>
            </span>
          </div>
        </mat-card>

        @if (!nonFriend()) {
          <app-thread-alias-editor [conversation]="conversation()" />
        }

        <mat-card appearance="outlined" class="conversation-actions">
          <button type="button" class="action-row" (click)="openSearch()">
            <span class="action-icon" aria-hidden="true">
              <app-icon
                [type]="AppIconType.SEARCH"
                [style]="{ width: '20px', height: '20px' }"
              />
            </span>
            <span class="action-label">{{
              'chat.menuSearch' | transloco
            }}</span>
            <app-icon
              class="action-chevron"
              [type]="AppIconType.CHEVRON_RIGHT"
              [style]="{ width: '18px', height: '18px' }"
            />
          </button>
          <div class="action-row">
            <span class="action-icon" aria-hidden="true">
              <app-icon
                [type]="AppIconType.MUTE"
                [style]="{ width: '20px', height: '20px' }"
              />
            </span>
            <span class="action-label">{{ 'chat.menuMute' | transloco }}</span>
            <mat-slide-toggle
              [checked]="conversation().muted === true"
              [disabled]="mutedSaving()"
              [attr.aria-label]="'chat.menuMute' | transloco"
              (change)="setMuted($event.checked)"
            />
          </div>
          <div class="action-row">
            <span class="action-icon" aria-hidden="true">
              <app-icon
                [type]="AppIconType.PIN"
                [style]="{ width: '20px', height: '20px' }"
              />
            </span>
            <span class="action-label">{{ 'chat.menuPin' | transloco }}</span>
            <mat-slide-toggle
              [checked]="conversation().pinned === true"
              [disabled]="pinnedSaving()"
              [attr.aria-label]="'chat.menuPin' | transloco"
              (change)="setPinned($event.checked)"
            />
          </div>
        </mat-card>

        @if (!nonFriend()) {
          <mat-card
            appearance="outlined"
            class="permission-card block-card"
            [class.on]="blockedControl()"
          >
            <span
              class="block-icon"
              [class.on]="blockedControl()"
              aria-hidden="true"
            >
              <app-icon
                [type]="AppIconType.BLOCK"
                [style]="{ width: '20px', height: '20px' }"
              />
            </span>
            <span class="permission-copy">
              <strong>{{ 'profile.block' | transloco }}</strong>
            </span>
            <mat-slide-toggle
              class="danger-switch"
              [checked]="blockedControl()"
              [class.saving]="blockedSaving()"
              [disabled]="unfriendPending()"
              [attr.aria-busy]="blockedSaving()"
              [attr.aria-label]="'profile.block' | transloco"
              (change)="setBlocked($event.checked)"
            />
          </mat-card>

          <div class="relationship-actions">
            <button
              mat-button
              color="warn"
              class="danger"
              type="button"
              (click)="removeFriend()"
              [disabled]="relationshipActionPending()"
            >
              <span>{{ 'chat.menuUnfriend' | transloco }}</span>
            </button>
          </div>
        }
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      :host {
        display: block;
        height: 100%;
        background: var(--app-surface);
      }
      .panel {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
      }
      .body {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        padding: 12px 0 calc(24px + var(--focused-input-keyboard-inset, 0px));
      }
      .share-action {
        height: 40px;
        padding: 0 8px;
        border: 0;
        border-radius: var(--app-radius-sm);
        display: inline-flex;
        align-items: center;
        gap: 4px;
        background: transparent;
        color: var(--app-brand);
        font-size: 14px;
        line-height: 20px;
        cursor: pointer;
      }
      .share-action:hover {
        background: var(--app-hover);
      }
      .share-action:focus-visible {
        outline: 2px solid var(--app-brand);
        outline-offset: -2px;
      }
      .identity {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
        padding: 8px 16px 12px;
      }
      .identity app-demand-avatar {
        width: 72px;
        height: 72px;
      }
      .profile-avatar {
        position: relative;
        display: block;
        width: 72px;
        height: 72px;
      }
      .peer-profile-card {
        margin: 0 16px 12px;
        overflow: hidden;
      }
      .profile-meta {
        height: 24px;
        padding: 0 12px;
        display: flex;
        align-items: center;
        box-sizing: border-box;
        border-bottom: 1px solid var(--app-border);
        background: var(--app-surface-subtle);
        color: var(--app-text-muted);
        font-size: 11px;
        font-weight: var(--app-font-weight-medium, 500);
        line-height: 16px;
        letter-spacing: 0.02em;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .peer-profile-row {
        min-height: 72px;
        padding: 12px 14px;
        display: flex;
        align-items: center;
        box-sizing: border-box;
      }
      .profile-copy {
        min-width: 0;
        flex: 1 1 auto;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .profile-copy strong {
        color: var(--app-text);
        font-size: 16px;
        font-weight: var(--app-font-weight-medium, 500);
        line-height: 24px;
        overflow-wrap: anywhere;
      }
      .profile-copy .description {
        color: var(--app-text-muted);
        font-size: 14px;
        font-weight: var(--app-font-weight-regular, 400);
        line-height: 20px;
        overflow-wrap: anywhere;
        white-space: pre-wrap;
      }
      .permission-card {
        margin: 18px 16px 0;
        padding: 12px 14px;
        display: flex;
        flex-direction: row;
        align-items: center;
        gap: 12px;
      }
      .conversation-actions {
        margin: 18px 16px 0;
        overflow: hidden;
      }
      .action-row {
        width: 100%;
        min-height: 52px;
        padding: 6px 14px;
        border: 0;
        border-bottom: 1px solid var(--app-border);
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 12px;
        background: transparent;
        color: var(--app-text);
        font: inherit;
        text-align: left;
      }
      .action-row:last-child {
        border-bottom: 0;
      }
      button.action-row {
        cursor: pointer;
      }
      button.action-row:hover {
        background: var(--app-hover);
      }
      button.action-row:focus-visible {
        outline: 2px solid var(--app-brand);
        outline-offset: -2px;
      }
      .action-icon {
        width: 32px;
        height: 32px;
        flex: 0 0 32px;
        display: grid;
        place-items: center;
        color: var(--app-text-muted);
      }
      .action-label {
        min-width: 0;
        flex: 1 1 auto;
        font-size: 14px;
        line-height: 20px;
      }
      .action-chevron {
        margin-left: auto;
        color: var(--app-text-muted);
      }
      .permission-copy {
        display: flex;
        flex: 1 1 auto;
        flex-direction: column;
      }
      .permission-copy strong {
        color: var(--app-text);
        font-size: 14px;
        font-weight: var(--app-font-weight-regular, 400);
        line-height: 20px;
      }
      .block-card.on .permission-copy strong {
        color: var(--app-danger);
      }
      .block-icon {
        width: 32px;
        height: 32px;
        flex: 0 0 32px;
        display: grid;
        place-items: center;
        color: var(--app-text-muted);
      }
      .block-icon.on {
        color: var(--app-danger);
      }
      mat-slide-toggle.saving {
        pointer-events: none;
      }
      .danger-switch {
        --mat-slide-toggle-selected-track-color: var(--app-danger);
        --mat-slide-toggle-selected-focus-track-color: var(--app-danger);
        --mat-slide-toggle-selected-hover-track-color: color-mix(
          in srgb,
          var(--app-danger) 86%,
          black
        );
        --mat-slide-toggle-selected-pressed-track-color: var(--app-danger);
        --mat-slide-toggle-selected-focus-state-layer-color: var(--app-danger);
        --mat-slide-toggle-selected-hover-state-layer-color: var(--app-danger);
        --mat-slide-toggle-selected-pressed-state-layer-color: var(
          --app-danger
        );
      }
      .relationship-actions {
        margin: 12px 16px 0;
        display: flex;
        flex-direction: column;
        align-items: stretch;
      }
      .relationship-actions > button {
        width: 100%;
        height: 48px;
        justify-content: center;
        padding: 0 12px;
        text-align: center;
      }
    `,
  ],
})
export class PeerProfileComponent {
  static readonly presentation: DialogPresentation = {
    layout: 'drawer',
    width: 400,
  };

  private readonly dialogRef = inject(DialogRef);
  requestBack(): void { this.goBack(); }

  readonly UserAvatarType = UserAvatarType;
  readonly AppIconType = AppIconType;
  readonly blockedControl = computed(() => this.conversation().relationshipStatus === 'blocked');
  readonly blockedSaving = signal(false);
  readonly unfriendPending = signal(false);
  readonly mutedSaving = signal(false);
  readonly pinnedSaving = signal(false);
  readonly relationshipActionPending = computed(
    () => this.blockedSaving() || this.unfriendPending(),
  );

  private readonly nav = inject(NavStateMachineService);
  private readonly conversations = inject(ConversationService);
  private readonly relationships = inject(RelationshipService);
  private readonly route = inject(DialogService);
  private readonly toast = inject(ToastService);
  private readonly transloco = inject(TranslocoService);
  private readonly contactCardShare = inject(ContactCardShareService);

  /** Business identity supplied by the owning Chatbox when opening this dialog. */
  readonly threadId = input.required<number>();
  // Lazily establish observation after Angular supplies the required input.
  // The inner signal owns updates; input identity is fixed for this dialog.
  private readonly observedPeer = computed(() =>
    this.conversations.observePeer(this.threadId(), this.dialogRef.signal),
  );
  readonly conversation = computed(() => this.observedPeer()());
  readonly peerProfileRef = computed(() => {
    const thread = this.conversation();
    return conversationAvatarProfile(thread);
  });
  readonly peer = computed(() => this.conversation());
  readonly nonFriend = computed(
    () => this.conversation().relationshipStatus === 'non-friend',
  );

  /** Closing remains available after binding work has ended. */
  goBack() {
    this.dialogRef.close();
  }

  shareContact(): void {
    if (this.dialogRef.signal.aborted || this.nonFriend()) return;
    const trd = this.conversation();
    this.contactCardShare.open(trd, this.route).pipe(
      abortWork(this.dialogRef.signal),
    ).subscribe({
      error: () => {
        if (!this.dialogRef.signal.aborted) this.toast.warn(this.transloco.translate('forward.sendFailed'));
      },
    });
  }

  openSearch(): void {
    if (this.dialogRef.signal.aborted) return;
    this.dialogRef.close();
    this.nav.openSearch();
  }

  setMuted(muted: boolean): void {
    if (this.dialogRef.signal.aborted || this.mutedSaving()) return;
    this.mutedSaving.set(true);
    this.conversations.setMuted({ threadId: this.threadId(), muted }).pipe(
      abortWork(this.dialogRef.signal),
      finalize(() => this.mutedSaving.set(false)),
    ).subscribe({
      next: (res) => {
        if (!this.dialogRef.signal.aborted && res.code !== 0) this.toast.warn(translateBizResult(res, this.transloco));
      },
      error: () => {
        if (!this.dialogRef.signal.aborted) this.toast.warn(this.transloco.translate('errors.networkError'));
      },
    });
  }

  setPinned(pinned: boolean): void {
    if (this.dialogRef.signal.aborted || this.pinnedSaving()) return;
    this.pinnedSaving.set(true);
    this.conversations.setPinned({ threadId: this.threadId(), pinned }).pipe(
      abortWork(this.dialogRef.signal),
      finalize(() => this.pinnedSaving.set(false)),
    ).subscribe({
      next: (res) => {
        if (!this.dialogRef.signal.aborted && res.code !== 0) this.toast.warn(translateBizResult(res, this.transloco));
      },
      error: () => {
        if (!this.dialogRef.signal.aborted) this.toast.warn(this.transloco.translate('errors.networkError'));
      },
    });
  }

  setBlocked(blocked: boolean): void {
    if (this.dialogRef.signal.aborted || this.nonFriend() || this.relationshipActionPending()) return;
    this.blockedSaving.set(true);
    this.conversations.setBlocked({ threadId: this.threadId(), blocked }).pipe(
      abortWork(this.dialogRef.signal),
      finalize(() => this.blockedSaving.set(false)),
    ).subscribe({
      next: (res) => {
        if (!this.dialogRef.signal.aborted && res.code !== 0) this.toast.warn(translateBizResult(res, this.transloco));
      },
      error: () => {
        if (!this.dialogRef.signal.aborted) this.toast.warn(this.transloco.translate('errors.networkError'));
      },
    });
  }

  removeFriend(): void {
    const trd = this.conversation();
    if (
      this.dialogRef.signal.aborted ||
      this.nonFriend() ||
      this.relationshipActionPending()
    )
      return;
    this.route.popupDlg(
      PopupType.CONFIRM,
      {
        icon: AppIconType.PERSON_REMOVE,
        titleKey: 'chat.unfriendConfirmTitle',
        messageKey: 'chat.unfriendConfirmBody',
        messageParams: {},
        confirmKey: 'chat.menuUnfriend',
        secondaryKey: 'common.cancel',
        danger: true,
      },
      (result) => {
        if (result?.action !== 'confirm') return;
        void this.finishRemoveFriend(trd);
      },
    );
  }

  private finishRemoveFriend(trd: ConversationItem): void {
    if (this.dialogRef.signal.aborted || this.unfriendPending()) return;
    this.unfriendPending.set(true);
    this.relationships.revokeRelationship({ threadId: trd.threadId }).pipe(
      abortWork(this.dialogRef.signal),
      finalize(() => this.unfriendPending.set(false)),
    ).subscribe({
      next: (res) => {
        if (!this.dialogRef.signal.aborted && res.code !== 0)
          this.toast.warn(translateBizResult(res, this.transloco));
        // Keep the dialog mounted; committed facts determine relationship state.
      },
      error: () => {
        if (!this.dialogRef.signal.aborted)
          this.toast.warn(this.transloco.translate('errors.networkError'));
      },
    });
  }
}
