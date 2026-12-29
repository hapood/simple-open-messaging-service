import { ApplicationRef, provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { KeyboardInsetService } from './keyboard-inset.service';
import { NativeComposerGeometryService } from './composer/native-composer-geometry.service';
import { SnackbarGeometryService } from './snackbar-geometry.service';

describe('SnackbarGeometryService', () => {
  const originalUserAgent = navigator.userAgent;
  const inset = signal(0);
  const active = signal(false);
  const composerHeight = signal<number | null>(64);
  const property = '--soms-snackbar-bottom-offset';
  const css = () => document.documentElement.style.getPropertyValue(property);
  const flush = () => TestBed.inject(ApplicationRef).tick();

  /** The compensation is an Android-host policy: browsers let overlays follow the visible viewport. */
  function setup(host: 'android' | 'browser' = 'android') {
    if (host === 'android') {
      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        value: 'Android test WebView',
      });
      window.__TAURI_INTERNALS__ = {};
    }
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: KeyboardInsetService, useValue: { inset } },
        { provide: NativeComposerGeometryService, useValue: { active, composerHeight } },
      ],
    });
    TestBed.inject(SnackbarGeometryService);
    flush();
  }

  beforeEach(() => {
    inset.set(0);
    active.set(false);
    composerHeight.set(64);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    document.documentElement.style.removeProperty(property);
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: originalUserAgent,
    });
    delete window.__TAURI_INTERNALS__;
  });

  it('tracks the global keyboard outside native chat and clears it when closed', () => {
    setup();
    expect(css()).toBe('calc(0px + var(--soms-safe-bottom, 0px))');
    inset.set(320);
    flush();
    expect(css()).toBe('calc(320px + var(--soms-safe-bottom, 0px))');
    inset.set(0);
    flush();
    expect(css()).toBe('calc(0px + var(--soms-safe-bottom, 0px))');
  });

  it('uses unified panel geometry with separately measured composer height', () => {
    setup();
    active.set(true);
    inset.set(288);
    flush();
    expect(css()).toBe('calc(352px + var(--soms-safe-bottom, 0px))');
    inset.set(0);
    flush();
    expect(css()).toBe('calc(64px + var(--soms-safe-bottom, 0px))');
  });

  it('ignores cached native geometry after leaving chat and restores it on return', () => {
    setup();
    active.set(true);
    inset.set(288);
    flush();
    active.set(false);
    inset.set(200);
    flush();
    expect(css()).toBe('calc(200px + var(--soms-safe-bottom, 0px))');
    inset.set(0);
    flush();
    expect(css()).toBe('calc(0px + var(--soms-safe-bottom, 0px))');
    active.set(true);
    flush();
    expect(css()).toBe('calc(64px + var(--soms-safe-bottom, 0px))');
  });

  it('keeps unknown native measurements as CSS fallback, not fabricated zero heights', () => {
    setup();
    active.set(true);
    composerHeight.set(null);
    flush();
    expect(css()).toBe('');
    composerHeight.set(64);
    inset.set(288);
    flush();
    expect(css()).toBe('calc(352px + var(--soms-safe-bottom, 0px))');
  });

  it('leaves browser positioning to CSS and the visible viewport', () => {
    setup('browser');
    inset.set(320);
    flush();
    expect(css()).toBe('');
  });

  it('removes the global override on destruction', () => {
    setup();
    TestBed.resetTestingModule();
    expect(css()).toBe('');
  });
});
