import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AppShowcaseComponent } from './app-showcase.component';
import { UploadShowcaseComponent } from '../interactions/upload-showcase.component';
import { detectPlatform } from '../download/platform-downloads';

type HomeDemo = 'direct' | 'group' | 'separate';

@Component({
  selector: 'app-home-page',
  imports: [RouterLink, AppShowcaseComponent, UploadShowcaseComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './home-page.component.scss',
  template: `
    <div class="home">
      <div class="hero-copy">
        <span class="eyebrow">INTERACTION PLAYGROUND</span>
        <h1>Simple Open Messaging Service</h1>
        <p class="hero-lead">
          A lightweight, self-hosted federated chat platform. Explore how
          everyday messaging feels in SOMS.
        </p>

        <div class="hero-actions">
          @if (detectedPlatform; as platform) {
            <a
              class="primary-cta"
              [href]="platform.primaryHref"
              target="_blank"
              rel="noopener noreferrer"
            >
              Download for {{ platform.name }}
            </a>
          } @else {
            <a class="primary-cta" routerLink="/download">
              Download
            </a>
          }
          <a class="more-link" routerLink="/download">
            Other platforms
          </a>
        </div>

        <div class="deploy-snippet">
          <div class="deploy-snippet__head">
            <span class="deploy-snippet__label">One-click self-host</span>
            <button
              type="button"
              class="deploy-snippet__copy"
              (click)="copyDeployCommand()"
            >
              {{ copied() ? 'Copied' : 'Copy' }}
            </button>
          </div>
          <pre class="deploy-snippet__code"><code>{{ deployCommand }}</code></pre>
        </div>
      </div>

      <div class="hero-stage">
        @if (step() === 'separate') {
          <app-upload-showcase
            mode="separate"
            [loop]="false"
            (finished)="advance()"
          />
        } @else if (step() === 'group') {
          <app-showcase scene="group" [chain]="false" (finished)="advance()" />
        } @else {
          <app-showcase scene="direct" [chain]="false" (finished)="advance()" />
        }
      </div>
    </div>
  `,
})
export class HomePageComponent {
  readonly step = signal<HomeDemo>('direct');
  readonly detectedPlatform = detectPlatform();
  readonly deployCommand =
    'curl -fsSL https://raw.githubusercontent.com/hapood/simple-open-messaging-service/main/deploy/soms.sh | sh';
  readonly copied = signal(false);

  private copyTimer: ReturnType<typeof setTimeout> | null = null;

  advance(): void {
    const order: readonly HomeDemo[] = ['direct', 'group', 'separate'];
    const next = order[(order.indexOf(this.step()) + 1) % order.length];
    this.step.set(next);
  }

  copyDeployCommand(): void {
    void navigator.clipboard?.writeText(this.deployCommand);
    this.copied.set(true);
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => {
      this.copied.set(false);
      this.copyTimer = null;
    }, 2000);
  }
}
