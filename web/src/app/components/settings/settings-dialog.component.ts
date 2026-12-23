import { injectPlatform } from '../../services/platform-bridge';
import { A11yModule } from '@angular/cdk/a11y';
import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  OnInit,
  inject,
  input,
  signal,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { DialogRef, DialogLifecycle } from '../../services/dialog-lifecycle';
import type { DialogPresentation } from '../../services/dialog-presentation';
import { AppIconType, IconComponent } from '../icon/icon.component';

import { BackgroundSyncService } from '../../services/background-sync.service';
import { LanguageService } from '../../services/language.service';
import { ThemeService } from '../../services/theme.service';
import { LayoutService } from '../../services/layout.service';
import { WebPushService } from '../../services/web-push.service';
import { WebsocketService } from '../../services/websocket.service';
import { PageHeaderComponent } from '../page-header/page-header.component';
import {
  buildSettingsCategories,
  type SettingsCategory,
  type SettingsCategoryId,
} from './settings-categories';

/** One Settings window across Shell layouts. Category selection and Back are
 * local business state; popup hosts only mount and layer this component. */
@Component({
  selector: 'app-settings-dialog',
  imports: [
    A11yModule,
    TranslocoPipe,
    IconComponent,
    PageHeaderComponent,
    NgComponentOutlet,
  ],
  template: `
    <div
      class="settings-dlg"
      [class.single-column]="singleColumn()"
      role="dialog"
      aria-modal="true"
      [attr.aria-label]="'settings.title' | transloco"
      cdkTrapFocus
      [cdkTrapFocusAutoCapture]="true"
      (keydown)="onKeydown($event)"
    >
      <app-page-header
        [title]="(singleColumn() && detailOpen() ? selectedCategory()?.titleKey ?? 'settings.title' : 'settings.title') | transloco"
        (back)="goBack()"
      />

      <div class="dlg-body">
        <!-- Left: category list (master) -->
        <nav class="cat-list" [hidden]="singleColumn() && detailOpen()">
          @for (c of visibleCategories(); track c.id) {
            <button
              type="button"
              class="cat-row"
              [class.selected]="selectedCategory()?.id === c.id"
              (click)="select(c.id)"
              [attr.aria-current]="selectedCategory()?.id === c.id ? 'true' : null"
            >
              <app-icon
                class="lead"
                [type]="c.icon"
                [style]="{ width: '20px', height: '20px' }"
              ></app-icon>
              <span class="cat-title">{{ c.titleKey | transloco }}</span>
            </button>
          }
        </nav>

        <!-- Right: selected category detail (the body-only sub-page renders here) -->
        <div class="cat-detail" [hidden]="singleColumn() && !detailOpen()">
          @if (selectedCategory(); as cat) {
            <ng-container *ngComponentOutlet="cat.component"></ng-container>
          }
        </div>
      </div>
    </div>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './settings-dialog.component.scss',
})
export class SettingsDialogComponent implements DialogLifecycle, OnInit {
  static readonly presentation: DialogPresentation = {
    layout: 'settings',
    width: 900,
    height: 680,
    singleton: true,
  };

  private readonly dialogRef = inject(DialogRef);
  private readonly layout = inject(LayoutService);

  requestBack(): void {
    this.goBack();
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    this.requestBack();
  }

  readonly singleColumn = computed(() => this.layout.mode() === 'compact');
  readonly detailOpen = signal(false);

  readonly AppIconType = AppIconType;

  /** Optional deep-link target: when the dialog is opened via the dialog manager with a
   *  category (e.g. Edit Profile → Devices), the right-hand pane starts on it instead of the first row. */
  readonly initialCategoryId = input<SettingsCategoryId | null>(null);

  private readonly transloco = inject(TranslocoService);
  private readonly theme = inject(ThemeService);
  private readonly language = inject(LanguageService);
  private readonly bgSync = inject(BackgroundSyncService);
  private readonly webPush = inject(WebPushService);
  private readonly ws = inject(WebsocketService);

  /** The shared category registry (owned by this dialog). */
  readonly categories = buildSettingsCategories({
    platform: injectPlatform(),
    theme: this.theme,
    language: this.language,
    bgSync: this.bgSync,
    webPush: this.webPush,
    ws: this.ws,
    transloco: this.transloco,
  });

  /** Visible categories, in display order. */
  readonly visibleCategories = computed(() =>
    this.categories
      .filter((c) => c.visible())
      .sort((a, b) => a.order - b.order),
  );

  /** The currently-selected category (local state — flat, no nav stack). Seeded from the deep-link input
   *  (when it names a visible category) or the first visible category, during input initialization. */
  readonly selectedId = signal<SettingsCategoryId | null>(null);

  /** The selected category object (for rendering its sub-page), or null. */
  readonly selectedCategory = computed<SettingsCategory | null>(
    () => this.visibleCategories().find((c) => c.id === this.selectedId())
      ?? this.visibleCategories()[0]
      ?? null,
  );

  ngOnInit(): void {
    const initial = this.initialCategoryId();
    const visible = this.visibleCategories();
    const selected = initial && visible.some(category => category.id === initial)
      ? initial : null;
    this.selectedId.set(selected ?? visible[0]?.id ?? null);
    this.detailOpen.set(selected !== null);
  }

  select(id: SettingsCategoryId): void {
    if (!this.visibleCategories().some(category => category.id === id)) return;
    this.selectedId.set(id);
    this.detailOpen.set(true);
  }

  /** Single-column detail consumes Back locally; otherwise close this ref.
   * TODO: The history scheduler must reconcile a consumed browser placeholder
   * when this local transition leaves the popup stack depth unchanged. */
  goBack(): void {
    if (this.singleColumn() && this.detailOpen()) {
      this.detailOpen.set(false);
      return;
    }
    this.dialogRef.close();
  }
}
