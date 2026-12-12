import {
  ChangeDetectionStrategy,
  Component,
  computed,
  signal,
} from '@angular/core';
import { LoginPageComponent } from '../app/pages/login-page/login-page.component';
import { AppNavigationService } from '../app/services/app-navigation.service';
import {
  ConfigService,
  type LoginMethod,
} from '../app/services/config.service';
import { ServerConfigDialogService } from '../app/services/server-config-dialog.service';

const loaded = signal(false);
const loginMethods = signal<Array<{
  key: LoginMethod;
  disabled: boolean;
}> | null>(null);
const cancelled = signal(false);
const navigation = signal('none');

const config = {
  loaded,
  loginMethods,
  cancelled,
  methodsForPlatform: computed(() =>
    (loginMethods() ?? [])
      .filter((method) => !method.disabled)
      .map((method) => method.key),
  ),
  ensureLoaded: () => Promise.resolve(),
  cancelLoad: () => {
    cancelled.set(true);
    loaded.set(true);
  },
  reload: () => {
    loaded.set(false);
    cancelled.set(false);
    loginMethods.set(null);
    return Promise.resolve();
  },
};

@Component({
  selector: 'app-login-gate-scene',
  imports: [LoginPageComponent],
  providers: [
    { provide: ConfigService, useValue: config },
    {
      provide: AppNavigationService,
      useValue: { redirect: (page: string) => navigation.set(String(page)) },
    },
    {
      provide: ServerConfigDialogService,
      useValue: { open: () => navigation.set('server-dialog') },
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="controls">
      <button type="button" (click)="loading()">Config loading</button>
      <button type="button" (click)="unreachable()">Server unreachable</button>
      <button type="button" (click)="cancelledState()">
        Connection cancelled
      </button>
    </div>
    <p>
      Real login page gate. These controls only publish the signals the page
      already reads; they do not fetch config or create a session. The retry
      button is the production action and returns to the loading state. The
      cancel control itself is native-shell only.
    </p>
    <div class="gate"><app-login-page /></div>
    <output aria-live="polite">Navigation: {{ navigation() }}</output>
  `,
  styles: `
    :host {
      display: block;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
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
    .gate {
      max-width: 920px;
      height: 640px;
      overflow: hidden;
      border: 1px solid var(--app-border);
      border-radius: 12px;
    }
    output {
      display: block;
      margin-top: 12px;
    }
  `,
})
export class LoginGateSceneComponent {
  readonly navigation = navigation;
  loading() {
    loaded.set(false);
    cancelled.set(false);
    loginMethods.set(null);
  }
  unreachable() {
    cancelled.set(false);
    loginMethods.set(null);
    loaded.set(true);
  }
  cancelledState() {
    loginMethods.set(null);
    cancelled.set(true);
    loaded.set(true);
  }
}
