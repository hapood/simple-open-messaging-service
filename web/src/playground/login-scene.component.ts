import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { throwError } from 'rxjs';
import { LoginComponent } from '../app/components/login/login.component';
import { AppNavigationService } from '../app/services/app-navigation.service';
import { AuthService } from '../app/services/auth.service';
import { ConfigService } from '../app/services/config.service';
import { LanguageService } from '../app/services/language.service';
import { ToastService } from '../app/services/toast.service';

const loginMethods = signal([
  { key: 'password' as const, disabled: false },
  { key: 'otp' as const, disabled: false },
]);
const registrationOpen = signal(true);
const registrationIntent = signal(0);
const notices = signal<string[]>([]);

/** Fixed public-config inputs. This is not a server, session, or QR transport. */
const config = {
  loginMethods,
  defaultLoginMethod: signal('password' as const),
  registrationOpen,
  loaded: signal(true),
  ensureLoaded: () => Promise.resolve(),
};

@Component({
  selector: 'app-login-scene',
  imports: [LoginComponent],
  providers: [
    { provide: ConfigService, useValue: config },
    { provide: LanguageService, useValue: { lang: signal('en') } },
    {
      provide: AuthService,
      useValue: {
        login: () => throwError(() => new Error('No session in the showcase')),
        otpLogin: () =>
          throwError(() => new Error('No session in the showcase')),
      },
    },
    {
      provide: AppNavigationService,
      useValue: {
        redirect: () => registrationIntent.update((count) => count + 1),
      },
    },
    {
      provide: ToastService,
      useValue: {
        warn: (message: string) =>
          notices.update((items) => [...items, message]),
      },
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="controls">
      <button type="button" (click)="registrationOpen.set(!registrationOpen())">
        Registration open / closed
      </button>
    </div>
    <p>
      Real login form with a fixed method policy. Password and one-time-code
      tabs, visibility, and validation are production behavior. Submit follows
      the production failure path; it does not create a session. QR is omitted
      because that stage starts a live authentication exchange.
    </p>
    <div class="login-frame"><app-login /></div>
    <output aria-live="polite">
      Register requests: {{ registrationIntent() }} · Notices:
      {{ notices().at(-1) ?? 'none' }}
    </output>
  `,
  styles: `
    :host {
      display: block;
    }
    .controls {
      display: flex;
      gap: 8px;
    }
    button,
    p,
    output {
      line-height: 20px;
    }
    button {
      font: inherit;
      padding: 8px 12px;
      border: 1px solid var(--app-border);
      border-radius: 8px;
      background: var(--app-surface);
      color: var(--app-text);
      cursor: pointer;
    }
    p {
      color: var(--app-text-muted);
    }
    .login-frame {
      max-width: 420px;
      border: 1px solid var(--app-border);
      border-radius: 12px;
      overflow: hidden;
      background: var(--app-surface);
    }
    output {
      display: block;
      margin-top: 12px;
    }
  `,
})
export class LoginSceneComponent {
  readonly registrationOpen = registrationOpen;
  readonly registrationIntent = registrationIntent;
  readonly notices = notices;
}
