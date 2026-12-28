import { TestBed } from '@angular/core/testing';
import { provideTransloco } from '@jsverse/transloco';
import { describe, expect, it, vi } from 'vitest';
import { InlineTranslocoLoader } from '../../i18n/transloco.loader';
import { ChatAppearanceService } from '../../services/chat-appearance.service';
import {
  buildSkeletonRows,
  MessageWindowSkeletonComponent,
  SKELETON_GROUP_GAP,
  SKELETON_PATTERN,
  skeletonRowsHeight,
} from './message-window-skeleton.component';

describe('window skeleton coverage', () => {
  it('stays transparent so chat wallpaper shows through, fills from the bottom, and respects self-avatar preference', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideTransloco({
          config: { availableLangs: ['en'], defaultLang: 'en' },
          loader: InlineTranslocoLoader,
        }),
      ],
    });
    const appearance = TestBed.inject(ChatAppearanceService);
    appearance.setShowSelfAvatar(true);

    const fixture = TestBed.createComponent(MessageWindowSkeletonComponent);
    const host: HTMLElement = fixture.nativeElement;
    host.style.position = 'relative';
    host.style.width = '400px';
    host.style.height = '1000px';
    host.style.setProperty('--soms-content-bottom-reserve', '80px');
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() =>
      expect(host.querySelectorAll('.row').length).toBeGreaterThan(8),
    );

    const hostBg = getComputedStyle(host).backgroundColor;
    expect(['transparent', 'rgba(0, 0, 0, 0)']).toContain(hostBg);

    const area = host.querySelector<HTMLElement>('.area')!;
    const rows = host.querySelector<HTMLElement>('.rows')!;
    expect(area.clientHeight).toBe(920);
    expect(rows.offsetTop + rows.offsetHeight).toBe(area.clientHeight);
    expect(rows.offsetTop).toBeLessThanOrEqual(0);
    expect(getComputedStyle(area).overflow).toBe('hidden');
    expect(host.querySelectorAll('.row.self .avatar-slot').length).toBeGreaterThan(0);
    expect(host.querySelectorAll('.row.other .avatar').length).toBeGreaterThan(0);

    appearance.setShowSelfAvatar(false);
    fixture.detectChanges();
    expect(host.querySelectorAll('.row.self .avatar-slot').length).toBe(0);
    expect(host.querySelectorAll('.row.other .avatar').length).toBeGreaterThan(0);

    fixture.destroy();
  });

  it.each([0, 1, 40, 64, 65, 600, 800, 1440, 2160])(
    'covers a %s-pixel viewport with coherent message groups and only top overflow',
    (height) => {
      const rows = buildSkeletonRows(height);
      const coverage = skeletonRowsHeight(rows);
      const maxGroupHeight = SKELETON_PATTERN.reduce(
        (max, item) => Math.max(max, item.height),
        0,
      );
      expect(coverage).toBeGreaterThanOrEqual(Math.max(1, height));
      // Completing a multi-message group at the top adds at most 2 rows beyond the threshold.
      expect(coverage - Math.max(1, height)).toBeLessThan(
        3 * (maxGroupHeight + SKELETON_GROUP_GAP) + SKELETON_GROUP_GAP,
      );
      expect(['single', 'head']).toContain(rows[0].group);
      expect(['single', 'tail']).toContain(rows[rows.length - 1].group);
    },
  );
});
