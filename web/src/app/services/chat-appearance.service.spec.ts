import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ChatAppearanceService } from './chat-appearance.service';
import { PreferenceStore } from './preference-store.service';

describe('ChatAppearanceService', () => {
  beforeEach(async () => {
    document.documentElement.removeAttribute('data-show-self-avatar');
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection()],
    });
    const preferences = TestBed.inject(PreferenceStore);
    await preferences.remove('soms.chat.showSelfAvatar');
  });

  it('defaults on and persists changes without bypassing the Entry transaction via CSS', async () => {
    const service = TestBed.inject(ChatAppearanceService);
    const preferences = TestBed.inject(PreferenceStore);

    expect(service.showSelfAvatar()).toBe(true);
    expect(document.documentElement.hasAttribute('data-show-self-avatar')).toBe(
      false,
    );

    service.setShowSelfAvatar(false);
    TestBed.flushEffects();

    expect(service.showSelfAvatar()).toBe(false);
    expect(await preferences.get('soms.chat.showSelfAvatar')).toBe(false);
    expect(document.documentElement.hasAttribute('data-show-self-avatar')).toBe(
      false,
    );
  });
});
