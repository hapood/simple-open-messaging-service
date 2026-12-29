import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
  ViewEncapsulation,
} from '@angular/core';
import { TranslocoModule } from '@jsverse/transloco';
import { PreventFocusStealDirective } from '../../directives/prevent-focus-steal.directive';
import { PreferenceStore } from '../../services/preference-store.service';
import { EMOJI_CATEGORIES } from './emoji-data';

interface EmojiTab {
  readonly id: string;
  readonly icon: string;
  readonly icons: readonly string[];
}

const RECENTS_KEY = 'soms.chat.emojiRecents';
const RECENTS_MAX = 32;

@Component({
  selector: 'app-emoji-picker',
  standalone: true,
  imports: [PreventFocusStealDirective, TranslocoModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  template: `
    <div
      class="ci-emoji-panel"
      appPreventFocusSteal
      [class.ci-emoji-panel--open]="open()"
      [attr.aria-hidden]="!open()"
      (click)="$event.stopPropagation()"
      role="dialog"
      [attr.aria-label]="'chat.emojiAria' | transloco"
    >
      <div class="ci-emoji-tabs" role="tablist">
        @for (cat of emojiTabs(); track cat.id) {
          <button
            type="button"
            class="ci-emoji-tab"
            role="tab"
            [id]="'emoji-tab-' + cat.id"
            [attr.aria-controls]="'emoji-panel-' + cat.id"
            [attr.aria-selected]="activeCategory() === cat.id"
            [class.ci-emoji-tab--active]="activeCategory() === cat.id"
            (click)="activeCategory.set(cat.id)"
            [attr.aria-label]="'chat.emojiTab.' + cat.id | transloco"
          >
            {{ cat.icon }}
          </button>
        }
      </div>
      <div class="ci-emoji-grids" (click)="onGridClick($event)">
        @for (tab of emojiTabs(); track tab.id) {
          <div
            class="ci-emoji-grid"
            role="tabpanel"
            [id]="'emoji-panel-' + tab.id"
            [attr.aria-labelledby]="'emoji-tab-' + tab.id"
            [attr.aria-hidden]="activeCategory() !== tab.id"
            [attr.inert]="activeCategory() === tab.id ? null : ''"
            [class.ci-emoji-grid--active]="activeCategory() === tab.id"
          >
            @for (e of tab.icons; track e) {
              <button type="button" class="ci-emoji" [attr.data-emoji]="e">
                {{ e }}
              </button>
            }
          </div>
        }
      </div>
    </div>
  `,
})
export class EmojiPickerComponent {
  private readonly preferences = inject(PreferenceStore);
  readonly open = input(false);
  readonly selectEmoji = output<string>();

  private recentsWriteRevision = 0;
  readonly recents = signal<string[]>([]);
  readonly activeCategory = signal<string>(
    this.recents().length ? 'recent' : (EMOJI_CATEGORIES[0]?.id ?? ''),
  );

  readonly emojiTabs = computed<EmojiTab[]>(() => {
    const rec = this.recents();
    const recentsTab: EmojiTab[] = rec.length
      ? [{ id: 'recent', icon: '🕐', icons: rec }]
      : [];
    const categoryTabs = EMOJI_CATEGORIES.map((c) => ({
      id: c.id,
      icon: c.icons[0] ?? '',
      icons: c.icons,
    }));
    return [...recentsTab, ...categoryTabs];
  });

  constructor() {
    void this.restoreRecents();
  }

  prepareOpen(): void {
    if (this.recents().length) this.activeCategory.set('recent');
  }

  onGridClick(event: MouseEvent): void {
    const btn = (event.target as HTMLElement).closest<HTMLElement>(
      '[data-emoji]',
    );
    if (!btn) return;
    const glyph = btn.dataset['emoji']!;
    this.pushRecent(glyph);
    this.selectEmoji.emit(glyph);
  }

  private pushRecent(e: string): void {
    const next = [e, ...this.recents().filter((x) => x !== e)].slice(
      0,
      RECENTS_MAX,
    );
    this.recents.set(next);
    this.recentsWriteRevision++;
    void this.preferences.set(RECENTS_KEY, next).catch(() => {});
  }

  private async restoreRecents(): Promise<void> {
    const revision = this.recentsWriteRevision;
    const stored = await this.preferences.get<unknown>(RECENTS_KEY);
    if (revision !== this.recentsWriteRevision) return;
    if (!Array.isArray(stored)) return;
    const values = stored.filter(
      (value): value is string => typeof value === 'string',
    );
    this.recents.set(values.slice(0, RECENTS_MAX));
    if (values.length > 0 && !this.activeCategory()) {
      this.activeCategory.set('recent');
    }
  }
}
