import {
  ChangeDetectionStrategy,
  Component,
  effect,
  signal,
} from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
      height: 100%;
    }
    .shell {
      min-height: 100%;
      display: flex;
      flex-direction: column;
      background: var(--app-bg);
      color: var(--app-text);
      font-size: 14px;
      line-height: 20px;
    }
    .topbar {
      position: sticky;
      top: 0;
      z-index: 20;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 12px 28px;
      border-bottom: 1px solid var(--app-border);
      background: var(--app-bg);
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      color: inherit;
      text-decoration: none;
      font-weight: 600;
      font-size: 16px;
      line-height: 24px;
    }
    .brand img {
      width: 24px;
      height: 24px;
      display: block;
    }
    .brand-sub {
      font-weight: 400;
      font-size: 13px;
      line-height: 20px;
      color: var(--app-text-muted);
    }
    .nav-links {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .nav-link {
      display: inline-flex;
      align-items: center;
      padding: 6px 12px;
      border-radius: 8px;
      color: var(--app-text-muted);
      text-decoration: none;
      font-size: 14px;
      line-height: 20px;
      font-weight: 500;
    }
    .nav-link:hover {
      background: var(--app-hover);
      color: var(--app-text);
    }
    .nav-link.active {
      background: var(--app-hover);
      color: var(--app-text);
    }
    .actions {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .theme-btn {
      font: inherit;
      font-size: 13px;
      line-height: 20px;
      font-weight: 500;
      padding: 6px 12px;
      border: 1px solid var(--app-border);
      border-radius: 8px;
      background: var(--app-surface);
      color: var(--app-text);
      cursor: pointer;
    }
    .theme-btn:hover {
      background: var(--app-hover);
    }
    .theme-btn:focus-visible,
    .nav-link:focus-visible,
    .brand:focus-visible {
      outline: 2px solid var(--app-brand);
      outline-offset: 3px;
    }
    .content {
      flex: 1;
      min-height: 0;
    }
    @media (max-width: 760px) {
      .topbar {
        padding: 12px 16px;
        flex-wrap: wrap;
      }
      .brand-sub {
        display: none;
      }
    }
  `,
  template: `
    <div class="shell" [attr.data-theme]="dark() ? 'dark' : 'light'">
      <header class="topbar">
        <a class="brand" routerLink="/">
          <img src="logo.svg" alt="" width="24" height="24" />
          <span>SOMS</span>
          <span class="brand-sub">Playground</span>
        </a>
        <nav class="nav-links" aria-label="Playground navigation">
          <a
            class="nav-link"
            routerLink="/"
            routerLinkActive="active"
            [routerLinkActiveOptions]="{ exact: true }"
          >
            Home
          </a>
          <a
            class="nav-link"
            routerLink="/interactions"
            routerLinkActive="active"
          >
            Demos
          </a>
          <a
            class="nav-link"
            routerLink="/download"
            routerLinkActive="active"
          >
            Download
          </a>
        </nav>
        <div class="actions">
          <a
            class="nav-link"
            href="https://github.com/hapood/simple-open-messaging-service"
            target="_blank"
            rel="noopener noreferrer"
          >
            GitHub &#8599;
          </a>
          <button
            class="theme-btn"
            type="button"
            (click)="dark.set(!dark())"
          >
            {{ dark() ? 'Light' : 'Dark' }}
          </button>
        </div>
      </header>
      <div class="content">
        <router-outlet />
      </div>
    </div>
  `,
})
export class PlaygroundShellComponent {
  readonly dark = signal(false);

  constructor() {
    effect(() => {
      const theme = this.dark() ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', theme);
      document.documentElement.style.colorScheme = theme;
    });
  }
}
