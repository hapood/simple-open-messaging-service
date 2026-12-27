import {
  ChangeDetectionStrategy,
  Component,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatListModule } from '@angular/material/list';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { PopupType } from '../../services/dialog-contracts';
import { DialogService } from '../../services/dialog.service';
import { LocalDataManagementService } from '../../services/local-data-management.service';
import { ToastService } from '../../services/toast.service';
import { AppIconType } from '../icon/model';

@Component({
  selector: 'app-settings-data',
  imports: [MatButtonModule, MatListModule, MatCardModule, TranslocoPipe],
  template: `
    <section class="settings-group">
      <mat-card appearance="outlined" class="settings-card">
        <mat-list>
          <mat-list-item>
            <span matListItemTitle>{{
              'settings.cachedMessages' | transloco
            }}</span>
            <span matListItemMeta>{{ loading() ? '…' : messageCount() }}</span>
          </mat-list-item>
          <mat-list-item>
            <span matListItemTitle>{{
              'settings.cachedMediaFiles' | transloco
            }}</span>
            <span matListItemMeta>{{ mediaUsage() }}</span>
          </mat-list-item>
          <mat-list-item>
            <span matListItemTitle>{{
              'settings.cachedAvatars' | transloco
            }}</span>
            <span matListItemMeta>{{ storageUsage(avatarBytes()) }}</span>
          </mat-list-item>
          <mat-list-item>
            <span matListItemTitle>{{
              'settings.temporaryUploads' | transloco
            }}</span>
            <span matListItemMeta>{{
              storageUsage(temporaryUploadBytes())
            }}</span>
          </mat-list-item>
          <mat-list-item>
            <span matListItemTitle>{{
              'settings.clearChatCache' | transloco
            }}</span>
            <span matListItemLine class="hint">{{
              'settings.clearChatCacheDesc' | transloco
            }}</span>
            <button
              mat-button
              matListItemMeta
              class="check-btn"
              type="button"
              [disabled]="clearing()"
              (click)="confirmClear()"
            >
              {{
                (clearing()
                  ? 'settings.clearingChatCache'
                  : 'settings.clearChatCacheAction'
                ) | transloco
              }}
            </button>
          </mat-list-item>
        </mat-list>
      </mat-card>
      <span class="hint">{{ 'settings.cacheStorageHint' | transloco }}</span>
    </section>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './sub-page.scss',
})
export class SettingsDataComponent implements OnInit {
  private readonly route = inject(DialogService);
  private readonly localData = inject(LocalDataManagementService);
  private readonly toast = inject(ToastService);
  private readonly transloco = inject(TranslocoService);
  readonly loading = signal(true);
  readonly clearing = signal(false);
  readonly messageCount = signal(0);
  readonly mediaBytes = signal<number | null>(null);

  readonly avatarBytes = signal<number | null>(null);
  readonly temporaryUploadBytes = signal<number | null>(null);

  readonly mediaUsage = () => this.storageUsage(this.mediaBytes());

  storageUsage(bytes: number | null): string {
    if (this.loading()) return '…';
    if (bytes === null)
      return this.transloco.translate('settings.cacheMeasurementUnavailable');
    return this.formatBytes(bytes);
  }

  ngOnInit(): void {
    void this.refresh();
  }

  confirmClear(): void {
    this.route.popupDlg(
      PopupType.CONFIRM,
      {
        icon: AppIconType.TRASH,
        titleKey: 'settings.clearChatCache',
        messageKey: 'settings.clearChatCacheConfirm',
        messageParams: {},
        confirmKey: 'settings.clearChatCacheAction',
        secondaryKey: 'common.cancel',
        danger: true,
      },
      (confirmed) => {
        if (confirmed?.action === 'confirm') void this.clearCache();
      },
    );
  }

  private async refresh(): Promise<void> {
    try {
      const stats = await this.localData.stats();
      this.messageCount.set(stats.messageCount);
      this.mediaBytes.set(stats.mediaBytes);
      this.avatarBytes.set(stats.avatarBytes);
      this.temporaryUploadBytes.set(stats.temporaryUploadBytes);
    } catch {
      this.toast.warn(this.transloco.translate('settings.cacheStatsFailed'));
    } finally {
      this.loading.set(false);
    }
  }

  private async clearCache(): Promise<void> {
    if (this.clearing()) return;
    this.clearing.set(true);
    try {
      await this.localData.clearChatCache();
      this.toast.info(this.transloco.translate('settings.chatCacheCleared'));
      await this.refresh();
    } catch {
      this.toast.warn(
        this.transloco.translate('settings.clearChatCacheFailed'),
      );
    } finally {
      this.clearing.set(false);
    }
  }

  private formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024)
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }
}
