import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  OnDestroy,
} from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { ThreadPasteItem, ThreadPasteQueueController } from '../../components/message-thread/thread-paste-queue.controller';
import {
  AppIconType,
  IconComponent,
} from '../../components/icon/icon.component';
import { DialogRef, type DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';

export interface PasteDialogInput {
  readonly queue: ThreadPasteQueueController;
  readonly onTextPaste?: (text: string) => void;
}

export type PasteDialogResult =
  | { readonly kind: 'send'; readonly items: readonly ThreadPasteItem[] }
  | undefined;

@Component({
  selector: 'app-paste-panel',
  standalone: true,
  imports: [IconComponent, TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pp-backdrop" role="presentation" (click)="cancel()">
      <section
        class="pp-panel"
        role="dialog"
        aria-modal="true"
        [attr.aria-label]="'chat.paste.title' | transloco"
        (click)="$event.stopPropagation()"
        (paste)="onPaste($event)"
        (keydown.escape)="cancel()"
      >
        <header class="pp-header">
          <div>
            <h2>{{ 'chat.paste.title' | transloco }}</h2>
            <p>{{ 'chat.paste.summary' | transloco: { count: items().length } }}</p>
          </div>
          <button
            type="button"
            class="pp-icon-button"
            (click)="cancel()"
            [attr.aria-label]="'common.close' | transloco"
          >
            ×
          </button>
        </header>

        <div class="pp-body">
          <div class="pp-items">
            @for (item of items(); track item.id) {
              <article class="pp-item">
                @if (item.previewUrl) {
                  <img [src]="item.previewUrl" alt="" />
                } @else {
                  <div class="pp-file-glyph" aria-hidden="true">
                    <app-icon [type]="AppIconType.FILE" />
                  </div>
                }
                <div class="pp-item-copy">
                  <strong [title]="item.name">{{ item.name }}</strong>
                  <span>{{ formatBytes(item.size) }}</span>
                </div>
                <button
                  type="button"
                  class="pp-remove"
                  (click)="removeItem(item.id)"
                  [attr.aria-label]="'chat.paste.removeItem' | transloco: { name: item.name }"
                >
                  ×
                </button>
              </article>
            }
          </div>
        </div>

        <footer class="pp-actions">
          <button
            type="button"
            class="pp-button pp-button--secondary"
            (click)="cancel()"
          >
            {{ 'common.cancel' | transloco }}
          </button>
          <button
            type="button"
            class="pp-button pp-button--primary"
            [disabled]="items().length === 0"
            (click)="confirm()"
          >
            {{ 'chat.paste.send' | transloco: { count: items().length } }}
          </button>
        </footer>
      </section>
    </div>
  `,
  styleUrl: './paste-panel.component.scss',
})
export class PasteDialogComponent implements DialogLifecycle, OnDestroy {
  static readonly presentation: DialogPresentation = {
    layout: 'modal',
    width: 480,
  };

  readonly AppIconType = AppIconType;
  private readonly dialogRef = inject(DialogRef);
  private readonly unregister: () => void;
  private submitted = false;

  readonly queue = input.required<ThreadPasteQueueController>();
  readonly onTextPaste = input<((text: string) => void) | undefined>(undefined);
  readonly items = computed(() => this.queue().items());

  constructor() {
    this.unregister = this.dialogRef.register(this);
  }

  requestBack(): void {
    this.cancel();
  }

  removeItem(id: string): void {
    this.queue().remove(id);
    if (this.queue().items().length === 0) {
      this.cancel();
    }
  }

  onPaste(event: ClipboardEvent): void {
    const data = event.clipboardData;
    if (!data || data.files.length === 0) return;
    event.preventDefault();
    const text = data.getData('text/plain');
    if (text) this.onTextPaste()?.(text);
    this.queue().appendWeb(Array.from(data.files));
  }

  cancel(): void {
    this.queue().cancel();
    this.dialogRef.close();
  }

  confirm(): void {
    const taken = this.queue().take();
    if (taken.length === 0) {
      this.dialogRef.close();
      return;
    }
    this.submitted = true;
    this.dialogRef.close({
      kind: 'send',
      items: taken,
    } satisfies PasteDialogResult);
  }

  ngOnDestroy(): void {
    this.unregister();
    if (!this.submitted) {
      this.queue().cancel();
    }
  }

  formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
}
