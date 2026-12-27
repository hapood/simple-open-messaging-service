import { A11yModule } from '@angular/cdk/a11y';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { DialogRef, type DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { DialogActionFooterComponent } from '../dialog-action-footer/dialog-action-footer.component';
import { ModalHeaderComponent } from '../modal-header/modal-header.component';

export interface SessionDetailsDialogData {
  device: string;
  client: string;
  userAgent: string | null;
  ip: string;
  signedIn: string;
  lastActive: string;
  expires: string;
  isCurrent: boolean;
}

@Component({
  selector: 'app-session-details-dialog',
  imports: [
    A11yModule,
    TranslocoPipe,
    ModalHeaderComponent,
    DialogActionFooterComponent,
  ],
  template: `
    <section
      role="dialog"
      aria-modal="true"
      [attr.aria-label]="data().device"
      class="card"
      cdkTrapFocus
      [cdkTrapFocusAutoCapture]="true"
      (keydown)="onKeydown($event)"
    >
      <app-modal-header [title]="data().device" (closed)="close()" />
      <div class="content">
        <dl>
          <div>
            <dt>{{ 'session.client' | transloco }}</dt>
            <dd>{{ data().client }}</dd>
          </div>
          @if (data().userAgent) {
            <div>
              <dt>{{ 'session.userAgent' | transloco }}</dt>
              <dd class="break">{{ data().userAgent }}</dd>
            </div>
          }
          <div>
            <dt>{{ 'session.ipLabel' | transloco }}</dt>
            <dd>{{ data().ip }}</dd>
          </div>
          <div>
            <dt>{{ 'session.signedInLabel' | transloco }}</dt>
            <dd>{{ data().signedIn }}</dd>
          </div>
          <div>
            <dt>{{ 'session.lastActiveLabel' | transloco }}</dt>
            <dd>{{ data().lastActive }}</dd>
          </div>
          <div>
            <dt>{{ 'session.expiresLabel' | transloco }}</dt>
            <dd>{{ data().expires }}</dd>
          </div>
        </dl>
      </div>
      <app-dialog-action-footer
        [cancelLabel]="'common.close' | transloco"
        (cancelled)="close()"
      />
    </section>
  `,
  styles: `
    :host {
      display: block;
      width: 100%;
      min-height: 0;
    }
    .card {
      display: flex;
      flex-direction: column;
      max-height: 100%;
    }
    .content {
      min-height: 0;
      overflow-y: auto;
      padding: 4px 20px;
    }
    dl {
      margin: 0;
    }
    dl > div {
      padding: 10px 0;
      border-bottom: 1px solid var(--app-border);
    }
    dl > div:last-child {
      border-bottom: 0;
    }
    dt {
      color: var(--app-text-muted);
      font-size: 12px;
      line-height: 18px;
    }
    dd {
      margin: 2px 0 0;
      color: var(--app-text);
      font-size: 14px;
      line-height: 20px;
    }
    .break {
      overflow-wrap: anywhere;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SessionDetailsDialogComponent implements DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'modal',
    width: 420,
    backdropDismiss: true,
  };

  readonly data = input.required<SessionDetailsDialogData>();
  private readonly ref = inject(DialogRef);
  // CDK owns local focus capture/restoration, not window ownership. Escape only
  // bubbles from this card; lower inert windows must not listen on document.
  onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    this.close();
  }

  requestBack(): void {
    this.close();
  }
  close(): void {
    this.ref.close();
  }
}
