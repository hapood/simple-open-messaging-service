import { A11yModule } from '@angular/cdk/a11y';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { DialogRef, type DialogLifecycle } from '../../services/dialog-lifecycle';
import { LayoutService } from '../../services/layout.service';
import { MatButtonModule } from '@angular/material/button';
import { TranslocoPipe } from '@jsverse/transloco';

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
  imports: [A11yModule, MatButtonModule, TranslocoPipe],
  template: `
    <div class="backdrop" (click)="close()"></div>
    <section
      role="dialog"
      aria-modal="true"
      [attr.aria-label]="data().device"
      class="card"
      [class.narrow]="layout.mode() === 'compact'"
      cdkTrapFocus
      [cdkTrapFocusAutoCapture]="true"
      (keydown)="onKeydown($event)"
    >
    <h2>{{ data().device }}</h2>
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
    <footer>
      <button mat-button cdkFocusInitial (click)="close()" type="button">
        {{ 'common.close' | transloco }}
      </button>
    </footer>
    </section>
  `,
  styles: `
    :host { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
    .backdrop { position: absolute; inset: 0; background: rgb(0 0 0 / 40%); }
    .card { position: relative; width: 420px; max-width: calc(100% - 32px);
      max-height: 100%; overflow-y: auto; background: var(--app-surface); border-radius: 12px; }
    .card.narrow { width: calc(100% - 32px); }
    h2 { margin: 0; padding: 16px; font-size: 20px; line-height: 28px; }
    .content { padding: 0 16px; }
    footer { display: flex; justify-content: flex-end; padding: 12px 16px; }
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
  readonly data = input.required<SessionDetailsDialogData>();
  protected readonly layout = inject(LayoutService);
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

  requestBack(): void { this.close(); }
  close(): void { this.ref.close(); }
}
