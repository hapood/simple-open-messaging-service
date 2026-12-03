import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MessageSceneComponent } from '../message-scene.component';
import { EditorSceneComponent } from '../editor-scene.component';

@Component({
  selector: 'app-home-page',
  imports: [RouterLink, MessageSceneComponent, EditorSceneComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './home-page.component.scss',
  template: `
    <div class="home">
      <section class="hero" aria-labelledby="hero-title">
        <span class="eyebrow">OPEN FEDERATED MESSAGING · SELF-HOSTED</span>
        <h1 id="hero-title">Simple Open Messaging Service</h1>
        <p class="hero-lead">
          A lightweight, self-hosted federated chat platform — combining
          email-like cross-domain simplicity, full ownership of your chat data,
          and a clean foundation for future lightweight AI agents.
        </p>
        <div class="cta-row">
          <a class="btn btn-primary" routerLink="/effects">
            Explore UI Effects
          </a>
          <a
            class="btn"
            href="https://github.com/hapood/simple-open-messaging-service"
            target="_blank"
            rel="noopener noreferrer"
          >
            GitHub Repository
          </a>
          <a
            class="btn"
            href="https://github.com/hapood/simple-open-messaging-service/blob/main/spec/v1/README.md"
            target="_blank"
            rel="noopener noreferrer"
          >
            SOMFP Protocol Spec
          </a>
          <a
            class="btn"
            href="https://soms.im/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Official Site
          </a>
        </div>
        <ul class="facts" aria-label="Project highlights">
          <li>MIT Licensed</li>
          <li>~160–200MB Server RAM</li>
          <li>~34MB Native Client</li>
          <li>SOMFP v1 Federation</li>
        </ul>
      </section>

      <section class="section" aria-labelledby="features-title">
        <div class="section-head">
          <h2 id="features-title">Designed for real self-hosting</h2>
          <p>
            SOMS is the reference implementation of SOMFP, built to run on a
            home NAS or personal server without heavy infrastructure.
          </p>
        </div>
        <div class="feature-grid">
          <article class="feature-card">
            <span class="feature-tag">Federation</span>
            <h3>As simple as email</h3>
            <p>
              Connect across independent domains with addresses like
              <code>alice&#64;example.com</code>. Server-to-server traffic
              runs over standard HTTPS with Ed25519 request signatures — no
              central directory required.
            </p>
          </article>
          <article class="feature-card">
            <span class="feature-tag">Footprint</span>
            <h3>Featherweight single stack</h3>
            <p>
              Runs on Fastify, Drizzle ORM, and PostgreSQL with zero external
              message brokers. If your server reboots or goes offline, durable
              pull sync catches up automatically on reconnect.
            </p>
          </article>
          <article class="feature-card">
            <span class="feature-tag">Ownership</span>
            <h3>Own your conversations</h3>
            <p>
              Keep messages, files, and media cleanly structured in your own
              PostgreSQL database and local storage — enabling instant
              server-side full-text search and reliable backups.
            </p>
          </article>
          <article class="feature-card">
            <span class="feature-tag">Clients</span>
            <h3>Lean cross-platform UI</h3>
            <p>
              Built with Angular and Rust/Tauri for Web, Desktop, and Android,
              featuring integer-pixel virtual scrolling, responsive motion, and
              1:1 WebRTC voice and video calls.
            </p>
          </article>
        </div>
      </section>

      <section class="section" aria-labelledby="preview-title">
        <div class="section-head">
          <h2 id="preview-title">Try production components live</h2>
          <p>
            These previews run the actual SOMS Angular components against local
            fixtures — no mock backend or simulated account state.
          </p>
        </div>
        <div class="preview-grid">
          <div class="preview-card">
            <div class="preview-card-head">
              <h3>Messages &amp; scrolling</h3>
              <code>ChatBoxScroller · TextRowComponent</code>
            </div>
            <app-message-scene />
          </div>
          <div class="preview-card">
            <div class="preview-card-head">
              <h3>Editor &amp; mention suggestions</h3>
              <code>ChatEditorComponent</code>
            </div>
            <app-editor-scene />
          </div>
        </div>
        <div class="section-footer">
          <a class="btn btn-primary" routerLink="/effects">
            View all 10 interactive scenes
          </a>
        </div>
      </section>

      <section class="bottom-cta" aria-labelledby="cta-title">
        <div>
          <h2 id="cta-title">Inspect every interaction or run your own node</h2>
          <p>
            Browse the full UI showcase or follow the quick-start guide on
            GitHub.
          </p>
        </div>
        <div class="cta-row">
          <a class="btn btn-primary" routerLink="/effects">Open UI Showcase</a>
          <a
            class="btn"
            href="https://github.com/hapood/simple-open-messaging-service#quick-start--deployment"
            target="_blank"
            rel="noopener noreferrer"
          >
            Quick Start
          </a>
        </div>
      </section>
    </div>
  `,
})
export class HomePageComponent {}
