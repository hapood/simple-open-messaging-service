import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  signal,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { DialogRef, DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { DialogService } from '../../services/dialog.service';
import { ExternalLinkService } from '../../services/external-link.service';
import { injectPlatform } from '../../services/platform-bridge';
import { DialogActionFooterComponent } from '../dialog-action-footer/dialog-action-footer.component';
import { ModalHeaderComponent } from '../modal-header/modal-header.component';

@Component({
  selector: 'app-link-original-dialog',
  standalone: true,
  imports: [ModalHeaderComponent, DialogActionFooterComponent, TranslocoPipe],
  template: `
    <section class="original">
      <app-modal-header
        [title]="'linkCard.original' | transloco"
        (closed)="close()"
      />
      <div class="content">
        <div class="body">{{ text() }}</div>
        <div class="url">{{ url() }}</div>
      </div>
      <app-dialog-action-footer
        [secondaryLabel]="
          (copied() ? 'common.saved' : 'linkCard.copy') | transloco
        "
        [primaryLabel]="'linkCard.open' | transloco"
        (secondaryTriggered)="copy()"
        (confirmed)="open()"
      />
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        min-height: 0;
      }
      .original {
        display: flex;
        flex-direction: column;
        max-height: 100%;
        color: var(--app-text);
      }
      .content {
        min-height: 0;
        flex: 1 1 auto;
        overflow-y: auto;
        padding: 16px 20px;
        text-align: left;
      }
      .body {
        width: 100%;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        user-select: text;
        font-size: 14px;
        line-height: 22px;
        color: var(--app-text);
      }
      .url {
        margin-top: 12px;
        padding: 8px 12px;
        border: 1px solid var(--app-border);
        border-radius: var(--app-radius-sm);
        background: var(--app-surface-subtle);
        color: var(--app-action-primary);
        user-select: text;
        overflow-wrap: anywhere;
        font-size: 13px;
        line-height: 20px;
      }
    `,
  ],
})
export class LinkOriginalDialogComponent implements DialogLifecycle {
  static readonly presentation: DialogPresentation = {
    layout: 'modal',
    width: 480,
  };

  private readonly platform = injectPlatform();
  private readonly dialogRef = inject(DialogRef);
  private readonly externalLinks = inject(ExternalLinkService);
  private readonly dialogs = inject(DialogService);
  readonly text = input.required<string>();
  readonly url = input.required<string>();
  readonly copied = signal(false);
  private copiedTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.copiedTimer));
  }

  requestBack(): void {
    this.close();
  }

  async copy(): Promise<void> {
    await this.platform.clipboard.writeText(this.text());
    this.copied.set(true);
    clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => this.copied.set(false), 1500);
  }

  async open(): Promise<void> {
    if (this.dialogRef.signal.aborted) return;
    await this.externalLinks.open(this.url(), this.dialogs);
  }

  close(): void {
    this.dialogRef.close();
  }
}
