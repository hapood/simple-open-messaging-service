import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { SessionStateService } from '../../services/session-state.service';
import { UserService } from '../../services/user.service';
import { LocalDomainService } from '../../services/local-domain.service';
import { ToastService } from '../../services/toast.service';
import { ProfileEditorComponent } from './profile-editor.component';

describe('ProfileEditorComponent', () => {
  function createComponent() {
    const sessionProfile = signal({
      id: 1,
      account: 'charlie',
      domain: 'chat.example.test',
      name: 'Charlie',
      bio: '',
      avatar: '',
    });
    TestBed.configureTestingModule({
      imports: [ProfileEditorComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: SessionStateService, useValue: { account: signal({ userId: 1, account: 'charlie', namespaceId: 0 }) } },
        {
          provide: UserService,
          useValue: {
            sessionProfile,
            updateSessionProfile: vi.fn(),
            updateProfile: vi.fn(),
          },
        },
        {
          provide: LocalDomainService,
          useValue: { domain: signal('chat.example.test') },
        },
        {
          provide: TranslocoService,
          useValue: { translate: (key: string) => key },
        },
        { provide: ToastService, useValue: { warn: vi.fn(), info: vi.fn() } },
      ],
    });
    // These tests exercise editor state and save behavior, not Transloco's template directive.
    TestBed.overrideComponent(ProfileEditorComponent, {
      set: { template: '', providers: [] },
    });
    return TestBed.createComponent(ProfileEditorComponent).componentInstance;
  }

  it('derives the account address from the namespace domain', () => {
    const component = createComponent();

    expect(component.accountAddress()).toBe('charlie@chat.example.test');
  });

  it('counts and limits nickname and bio by Unicode code points', () => {
    const component = createComponent();

    component.onNameInput('😀'.repeat(40));
    component.onBioInput('🧪'.repeat(140));

    expect(component.name()).toBe('😀'.repeat(31));
    expect(component.nameLength()).toBe(31);
    expect(component.bio()).toBe('🧪'.repeat(120));
    expect(component.bioLength()).toBe(120);
    expect(component.isNameValid()).toBe(true);
  });

  it('warns with a localized toast for an invalid avatar and keeps the draft for retry', async () => {
    const component = createComponent();
    const user = TestBed.inject(UserService);
    vi.mocked(user.updateProfile).mockReturnValue(
      of({ code: 10000, message: 'invalid avatar' }),
    );
    const avatar = new File(['avatar'], 'avatar.png', { type: 'image/png' });
    component.pendingAvatar.set(avatar);

    await component.save();

    expect(component.saving()).toBe(false);
    expect(TestBed.inject(ToastService).warn).toHaveBeenCalledWith(
      'profile.avatarInvalid',
    );
    expect(component.pendingAvatar()).toBe(avatar);
    expect(user.updateSessionProfile).not.toHaveBeenCalled();
  });

  it('warns via toast for other business responses and network errors', async () => {
    const component = createComponent();
    const user = TestBed.inject(UserService);
    const toast = TestBed.inject(ToastService);
    component.onBioInput('new bio');
    vi.mocked(user.updateProfile).mockReturnValueOnce(
      of({ code: 99999, message: 'server rejection' }),
    );
    await component.save();
    expect(toast.warn).toHaveBeenCalledWith('server rejection');

    vi.mocked(user.updateProfile).mockReturnValueOnce(
      throwError(() => new Error('offline')),
    );
    await component.save();
    expect(toast.warn).toHaveBeenCalledWith('profile.saveFailed');
    expect(component.saving()).toBe(false);
    expect(component.canSave()).toBe(true);
  });
});
