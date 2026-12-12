import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { DIALOG_REF, DialogLifecycle } from '../../services/dialog-lifecycle';
import { AppIconType, IconComponent } from '../icon/icon.component';

import { BackgroundSyncService } from '../../services/background-sync.service';
import { LanguageService } from '../../services/language.service';
import { ThemeService } from '../../services/theme.service';
import { WebPushService } from '../../services/web-push.service';
import { WebsocketService } from '../../services/websocket.service';
import { PageHeaderComponent } from '../page-header/page-header.component';
import {
  buildSettingsCategories,
  type SettingsCategory,
  type SettingsCategoryId,
} from './settings-categories';

/**
 * The DESKTOP/TABLET Settings surface — a wide two-column Material dialog (category list on the left,
 * the selected category's detail on the right), opened via the dialog manager.
 *
 * Unlike the mobile {@link SettingsComponent} (drill-in: root → sliding sub-page), this is FLAT: both
 * columns are visible at once and selecting a category just updates a local signal — there is no
 * navigation stack to peel, so back / hardware-back closes the whole dialog in one step. It reuses the
 * exact same category registry ({@link buildSettingsCategories}) and body-only sub-page components as the
 * mobile surface; only the interaction model and the dialog shell differ.
 *
 * RootPopup gives the dialog a bounded workspace height so the fixed header stays visible while the two
 * columns scroll independently when their content exceeds the available vertical space.
 */
@Component({
  selector: 'app-settings-dialog',
  imports: [
    TranslocoPipe,
    IconComponent,
    PageHeaderComponent,
    NgComponentOutlet,
  ],
  template: `
    <div class="settings-dlg">
      <app-page-header
        [title]="'settings.title' | transloco"
        (back)="goBack()"
      />

      <div class="dlg-body">
        <!-- Left: category list (master) -->
        <nav class="cat-list">
          @for (c of visibleCategories(); track c.id) {
            <button
              type="button"
              class="cat-row"
              [class.selected]="selectedId() === c.id"
              (click)="select(c.id)"
              [attr.aria-current]="selectedId() === c.id ? 'true' : null"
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
        <div class="cat-detail">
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
export class SettingsDialogComponent implements DialogLifecycle {
  private readonly dialogRef = inject(DIALOG_REF);

  requestBack(): void {
    this.dialogRef.close();
  }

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

  /** The shared category registry (same one the mobile surface uses). */
  readonly categories = buildSettingsCategories({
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
   *  (when it names a visible category) or the first visible category, via the constructor effect below. */
  readonly selectedId = signal<SettingsCategoryId | null>(null);

  /** The selected category object (for rendering its sub-page), or null. */
  readonly selectedCategory = computed<SettingsCategory | null>(
    () => this.categories.find((c) => c.id === this.selectedId()) ?? null,
  );

  constructor() {
    // Seed the selection once inputs are bound (ngComponentOutlet binds before first CD, so this effect
    // runs after `initialCategoryId` is available). Guarded by the null check so it never overwrites a
    // later user selection — it fires until the first set, then no-ops.
    effect(() => {
      if (this.selectedId() !== null) return;
      const init = this.initialCategoryId();
      const visible = this.visibleCategories();
      const pick =
        init && visible.some((c) => c.id === init)
          ? init
          : (visible[0]?.id ?? null);
      this.selectedId.set(pick);
    });
  }

  select(id: SettingsCategoryId): void {
    this.selectedId.set(id);
  }

  /** Close this dialog by its owner-bound reference. */
  goBack(): void {
    this.dialogRef.close();
  }
}
