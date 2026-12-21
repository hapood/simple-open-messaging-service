import { KeyboardInsetService } from '../../services/keyboard-inset.service';
import { NativeComposerService } from '../../services/native-composer.service';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { CallAdapterService } from '../../services/call-adapter.service';
import { CallEventService } from '../../services/call-event.service';
import { CallPresentationService } from '../../services/call-presentation.service';
import { AppIconType, IconComponent } from '../icon/icon.component';
import { DemandAvatarComponent } from '../user-avatar/demand-avatar.component';
import { UserAvatarType } from '../user-avatar/model';
import { ConversationListService } from '../../services/conversation-list.service';
import { callPeerPresentation } from '../../services/call-peer-presentation';

@Component({
  selector: 'app-call-banner',
  imports: [IconComponent, TranslocoModule, DemandAvatarComponent],
  template: `
    @if (visible()) {
      <div
        class="call-banner"
        [style.bottom]="floatingBottom()"
        role="status"
        [style.transform]="dragTransform()"
        (pointerdown)="onDragStart($event)"
        (pointermove)="onDragMove($event)"
        (pointerup)="onDragEnd($event)"
        (pointercancel)="onDragEnd($event)"
      >
        <button
          class="call-summary"
          type="button"
          (click)="restore($event)"
          [attr.aria-label]="'call.returnToCall' | transloco"
        >
          <span class="avatar">
            @if (peer(); as identity) {
              <app-demand-avatar
                [type]="UserAvatarType.OTHER"
                [name]="peerName() || '?'"
                [account]="identity.account"
                [domainSource]="{
                  type: 'namespace',
                  namespaceId: identity.namespaceId,
                }"
                [profile]="peerProfile()"
              />
            } @else {
              <app-demand-avatar [loading]="true" />
            }
          </span>
          <span class="copy"
            ><strong>{{ peerName() || ('call.audioCall' | transloco) }}</strong
            ><span>{{ status() }}</span></span
          >
        </button>
        @if (state().phase === 'incoming') {
          <button
            class="action decline"
            type="button"
            (click)="decline()"
            [attr.aria-label]="'call.decline' | transloco"
          >
            <app-icon
              [type]="AppIconType.PHONE_END"
              [style]="iconSize"
            ></app-icon>
          </button>
          <button
            class="action accept"
            type="button"
            (click)="accept()"
            [attr.aria-label]="'call.accept' | transloco"
          >
            <app-icon [type]="AppIconType.PHONE" [style]="iconSize"></app-icon>
          </button>
        } @else if (state().phase !== 'ended') {
          <button
            class="action end"
            type="button"
            (click)="hangUp()"
            [attr.aria-label]="'call.end' | transloco"
          >
            <app-icon
              [type]="AppIconType.PHONE_END"
              [style]="iconSize"
            ></app-icon>
          </button>
        }
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: block;
        position: fixed;
        z-index: 40;
        bottom: calc(var(--soms-composer-height, 0px) + var(--soms-safe-bottom, 0px) + 16px);
        width: max-content;
        max-width: 240px;
        pointer-events: none;
      }
      :host(.edge-left) {
        left: 16px;
      }
      :host(.edge-right) {
        right: 16px;
      }
      .call-banner {
        height: 48px;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 0 8px;
        border: 1px solid var(--app-border);
        border-radius: 24px;
        color: var(--app-text);
        background: var(--app-surface);
        box-shadow: 0 8px 24px rgb(0 0 0 / 18%);
        pointer-events: auto;
      }
      .call-summary {
        min-width: 0;
        flex: 1;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 0;
        border: 0;
        color: inherit;
        text-align: left;
        background: transparent;
      }
      .avatar {
        width: 36px;
        height: 36px;
        flex: 0 0 36px;
        overflow: hidden;
        border-radius: 18px;
      }
      .copy {
        min-width: 0;
        display: flex;
        flex-direction: column;
      }
      .copy strong {
        overflow: hidden;
        font-size: 14px;
        line-height: 18px;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .copy span {
        overflow: hidden;
        font-size: 12px;
        line-height: 16px;
        color: var(--app-text-muted);
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .action {
        width: 36px;
        height: 36px;
        flex: 0 0 36px;
        display: grid;
        place-items: center;
        border: 0;
        border-radius: 18px;
        color: #fff;
        background: var(--app-danger, #dc2626);
      }
      .accept {
        background: var(--app-success, #16a34a);
      }
    `,
  ],
  host: { '[class.edge-left]': 'edge() === "left"', '[class.edge-right]': 'edge() !== "left"' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CallBannerComponent {
  readonly panelGeometry = inject(KeyboardInsetService);
  readonly composerGeometry = inject(NativeComposerService);
  readonly floatingBottom = computed(() => {
    const composer = this.composerGeometry.active()
      ? this.composerGeometry.composerHeight()
      : 0;
    if (composer === null) return null;
    return `calc(${this.panelGeometry.inset() + composer + 16}px + var(--soms-safe-bottom, 0px))`;
  });
  readonly events = inject(CallEventService);
  readonly adapter = inject(CallAdapterService);
  readonly presentation = inject(CallPresentationService);
  private readonly conversations = inject(ConversationListService);
  private readonly transloco = inject(TranslocoService);
  readonly state = computed(() => this.events.callState());
  // The peer identity/name comes from the shared thread-record resolver — the same source as the
  // call screen — not from the transport-provided snapshot fields. The template's own fallbacks
  // ('?' / the generic call label) are terminal presentation guards only.
  private readonly peerView = callPeerPresentation(
    this.conversations,
    this.state,
  );
  readonly peer = this.peerView.peer;
  readonly peerName = this.peerView.name;
  readonly peerProfile = this.peerView.profile;
  readonly visible = computed(
    () =>
      this.presentation.minimized() &&
      this.state().phase !== 'idle' &&
      this.state().callType !== 'VIDEO',
  );
  readonly AppIconType = AppIconType;
  readonly UserAvatarType = UserAvatarType;
  readonly iconSize = { width: '20px', height: '20px' };
  readonly edge = signal<'left' | 'right'>('right');
  private readonly drag = signal<{ x: number; y: number } | null>(null);
  readonly dragTransform = computed(() => {
    const drag = this.drag();
    return drag ? `translate(${drag.x}px, ${drag.y}px)` : 'none';
  });
  private dragOrigin?: { pointerX: number; pointerY: number; x: number; y: number };
  private suppressClick = false;

  onDragStart(event: PointerEvent): void {
    if (!(event.target instanceof Element) || event.target.closest('.action')) return;
    event.currentTarget instanceof HTMLElement &&
      event.currentTarget.setPointerCapture(event.pointerId);
    this.dragOrigin = {
      pointerX: event.clientX,
      pointerY: event.clientY,
      x: this.drag()?.x ?? 0,
      y: this.drag()?.y ?? 0,
    };
  }

  onDragMove(event: PointerEvent): void {
    const origin = this.dragOrigin;
    if (!origin) return;
    const x = origin.x + event.clientX - origin.pointerX;
    const y = origin.y + event.clientY - origin.pointerY;
    if (Math.abs(x) > 4 || Math.abs(y) > 4) this.suppressClick = true;
    this.drag.set({ x, y });
  }

  restore(event: Event): void {
    if (!this.suppressClick) {
      this.presentation.restore();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.suppressClick = false;
  }

  onDragEnd(event: PointerEvent): void {
    if (!this.dragOrigin) return;
    this.dragOrigin = undefined;
    this.drag.set(null);
    this.edge.set(event.clientX < window.innerWidth / 2 ? 'left' : 'right');
  }
  readonly status = computed(() =>
    this.transloco.translate(`call.${this.state().phase}`),
  );

  accept(): void {
    const sid = this.state().callSid;
    if (sid) this.adapter.accept(sid);
  }
  decline(): void {
    const sid = this.state().callSid;
    if (sid) this.adapter.decline(sid);
  }
  hangUp(): void {
    const state = this.state();
    const sid = state.callSid;
    if (!sid) return;
    if (
      state.phase === 'starting' ||
      state.phase === 'calling' ||
      state.phase === 'ringing'
    )
      this.adapter.cancel(sid);
    else this.adapter.end(sid, 'completed');
  }
}
