import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { Subject } from 'rxjs';
import { AppNavigationService } from '../../services/app-navigation.service';
import { AuthService } from '../../services/auth.service';
import { ConfigService } from '../../services/config.service';
import { LanguageService } from '../../services/language.service';
import { ToastService } from '../../services/toast.service';
import { LoginComponent } from './login.component';

describe('LoginComponent cancellation', () => {
  it('allows another attempt when server setup cancels authentication without a response', () => {
    const pending = new Subject<never>();
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: { login: () => pending } },
        {
          provide: ConfigService,
          useValue: {
            ensureLoaded: () => Promise.resolve(),
            loginMethods: signal([{ key: 'password', disabled: false }]),
            defaultLoginMethod: signal('password'),
            registrationOpen: signal(false),
            methodsForPlatform: signal(['password']),
          },
        },
        {
          provide: TranslocoService,
          useValue: { translate: (key: string) => key },
        },
        // The component only reads the language signal; the real service drags translation
        // dictionaries and preference restoration into this cancellation-focused spec.
        { provide: LanguageService, useValue: { lang: signal('en') } },
        { provide: AppNavigationService, useValue: {} },
        { provide: ToastService, useValue: { warn: vi.fn(), info: vi.fn() } },
      ],
    });
    const component = TestBed.runInInjectionContext(
      () =>
        new LoginComponent(
          TestBed.inject(AuthService),
          TestBed.inject(AppNavigationService),
        ),
    );
    const success = vi.fn();
    component.onSuccess.subscribe(success);
    component.login();
    expect(component.isLoging()).toBe(true);
    pending.complete();
    expect(component.isLoging()).toBe(false);
    expect(success).not.toHaveBeenCalled();
  });

  it('allows another attempt when server setup cancels OTP login without a response', () => {
    const pending = new Subject<never>();
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: { otpLogin: () => pending } },
        {
          provide: ConfigService,
          useValue: {
            ensureLoaded: () => Promise.resolve(),
            loginMethods: signal([{ key: 'otp', disabled: false }]),
            defaultLoginMethod: signal('otp'),
            registrationOpen: signal(false),
            methodsForPlatform: signal(['otp']),
          },
        },
        {
          provide: TranslocoService,
          useValue: { translate: (key: string) => key },
        },
        // The component only reads the language signal; the real service drags translation
        // dictionaries and preference restoration into this cancellation-focused spec.
        { provide: LanguageService, useValue: { lang: signal('en') } },
        { provide: AppNavigationService, useValue: {} },
        { provide: ToastService, useValue: { warn: vi.fn(), info: vi.fn() } },
      ],
    });
    const component = TestBed.runInInjectionContext(
      () =>
        new LoginComponent(
          TestBed.inject(AuthService),
          TestBed.inject(AppNavigationService),
        ),
    );
    component.setMethod('otp');
    component.account.set('alice');
    component.code.set('123456');
    component.login();
    expect(component.isLoging()).toBe(true);
    pending.complete();
    expect(component.isLoging()).toBe(false);
  });
});
