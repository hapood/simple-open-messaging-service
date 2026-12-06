import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import {
  PLATFORM_DOWNLOADS,
  RELEASE_TAG,
  detectPlatform,
} from './platform-downloads';

@Component({
  selector: 'app-download-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './download-page.component.scss',
  template: `
    <div class="download">
      <div class="download-hero">
        <span class="eyebrow">GET SOMS · {{ releaseTag }}</span>
        <h1>Download &amp; Deploy</h1>
        <p class="download-lead">
          Run the native client on your device, or self-host your own server in
          minutes.
        </p>
      </div>

      <h2 class="section-title">Client Downloads</h2>
      <div class="platform-grid">
        @for (platform of platforms; track platform.id) {
          <div
            class="platform-card"
            [class.platform-card--recommended]="
              detectedPlatform?.id === platform.id
            "
          >
            <div class="platform-meta">
              <span class="platform-name">
                {{ platform.name }}
                @if (detectedPlatform?.id === platform.id) {
                  <span class="recommended-badge">This device</span>
                }
              </span>
              <span class="platform-desc">{{ platform.desc }}</span>
            </div>
            <div class="platform-actions">
              @for (link of platform.links; track link.href) {
                <a
                  class="download-btn"
                  [href]="link.href"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {{ link.label }}
                </a>
              }
            </div>
          </div>
        }
      </div>

      <p class="releases-note">
        Looking for checksums or older builds?
        <a
          href="https://github.com/hapood/simple-open-messaging-service/releases"
          target="_blank"
          rel="noopener noreferrer"
        >
          View all releases on GitHub &rarr;
        </a>
      </p>

      <h2 class="section-title">One-Click Self-Host</h2>
      <div class="deploy-card">
        <div class="deploy-header">
          <p class="deploy-subtitle">
            Run on any Linux server or NAS with Docker installed:
          </p>
          <button type="button" class="copy-btn" (click)="copyCommand()">
            {{ copied() ? 'Copied' : 'Copy' }}
          </button>
        </div>

        <pre class="command-box"><code>{{ deployCommand }}</code></pre>

        <div class="deploy-links">
          <a
            href="https://github.com/hapood/simple-open-messaging-service/blob/main/docs/deployment/deployment.md"
            target="_blank"
            rel="noopener noreferrer"
          >
            Deployment guide &rarr;
          </a>
        </div>
      </div>
    </div>
  `,
})
export class DownloadPageComponent {
  readonly releaseTag = RELEASE_TAG;
  readonly platforms = PLATFORM_DOWNLOADS;
  readonly detectedPlatform = detectPlatform();
  readonly deployCommand =
    'curl -fsSL https://raw.githubusercontent.com/hapood/simple-open-messaging-service/main/deploy/soms.sh | sh';
  readonly copied = signal(false);

  private copyTimer: ReturnType<typeof setTimeout> | null = null;

  copyCommand(): void {
    void navigator.clipboard?.writeText(this.deployCommand);
    this.copied.set(true);
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => {
      this.copied.set(false);
      this.copyTimer = null;
    }, 2000);
  }
}
