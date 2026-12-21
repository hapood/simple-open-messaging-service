import { TestBed } from '@angular/core/testing';
import { PLATFORM } from './platform-bridge';
import { videoCasDigest } from './video/video-cas';
import { canonicalOrigin, originIsInsecure } from './origin/server-origin';

/**
 * canonicalOrigin unit tests — the //api/v1 prevention.
 *
 * Display/configuration origins are normalized at the native mirror boundary.
 * Native API routing remains in Rust and API_PREFIX stays relative on every host.
 * The utility also makes a canonical origin safe for explicit path concatenation.
 */
describe('canonicalOrigin', () => {
  it('strips a single trailing slash (the regression this guards)', () => {
    expect(canonicalOrigin('https://soms.example.com:7667/')).toBe(
      'https://soms.example.com:7667',
    );
  });

  it('strips multiple trailing slashes', () => {
    expect(canonicalOrigin('https://soms.example.com:7667///')).toBe(
      'https://soms.example.com:7667',
    );
  });

  it('leaves a slash-free origin unchanged', () => {
    expect(canonicalOrigin('https://soms.example.com:7667')).toBe(
      'https://soms.example.com:7667',
    );
  });

  it('trims surrounding whitespace', () => {
    expect(canonicalOrigin('  https://soms.example.com:7667/  ')).toBe(
      'https://soms.example.com:7667',
    );
  });

  it('only strips the tail — an embedded path is otherwise preserved', () => {
    expect(canonicalOrigin('https://host/sub/path/')).toBe(
      'https://host/sub/path',
    );
  });

  it('empty stays empty (unconfigured origin)', () => {
    expect(canonicalOrigin('')).toBe('');
  });

  it('whitespace-only collapses to empty', () => {
    expect(canonicalOrigin('   ')).toBe('');
  });

  it('produces no "//api" when concatenated onto an api/v1 path', () => {
    const origin = canonicalOrigin('https://soms.example.com:7667/');
    const url = `${origin}/api/v1/auth/login`;
    // Exact equality is the guard: if canonicalOrigin failed to strip the trailing slash, `url` would be
    // "...7667//api/v1/auth/login" and would not match. (Asserting `.not.toContain('//')` directly is a
    // trap — every https URL contains "//" in its scheme.)
    expect(url).toBe('https://soms.example.com:7667/api/v1/auth/login');
  });
});

describe('origin security posture', () => {
  it('flags empty, HTTP and other schemes but accepts case-insensitive HTTPS', () => {
    expect(originIsInsecure('')).toBe(true);
    expect(originIsInsecure('http://192.168.1.1')).toBe(true);
    expect(originIsInsecure('file://server')).toBe(true);
    expect(originIsInsecure('HTTPS://chat.example')).toBe(false);
  });
});

describe('assetUrl', () => {
  const originalTauriInternals = window.__TAURI_INTERNALS__;
  const originalUserAgent = navigator.userAgent;

  afterEach(() => {
    window.__TAURI_INTERNALS__ = originalTauriInternals;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: originalUserAgent,
    });
  });

  function setRuntime(tauri: boolean, userAgent: string): void {
    window.__TAURI_INTERNALS__ = tauri ? {} : undefined;
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: userAgent,
    });
  }

  it('uses the Android HTTP custom-protocol mapping', () => {
    setRuntime(true, 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36');
    expect(
      TestBed.inject(PLATFORM).mediaUrl.assetUrl('/uploads/cas/a.png'),
    ).toBe('http://media.localhost/uploads/cas/a.png');
  });

  it('uses the Windows HTTP custom-protocol mapping', () => {
    setRuntime(true, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    expect(
      TestBed.inject(PLATFORM).mediaUrl.assetUrl('/uploads/cas/a.png'),
    ).toBe('http://media.localhost/uploads/cas/a.png');
  });

  it('keeps the native scheme on other Tauri platforms', () => {
    setRuntime(true, 'Mozilla/5.0 (X11; Linux x86_64)');
    expect(
      TestBed.inject(PLATFORM).mediaUrl.assetUrl('/uploads/cas/a.png'),
    ).toBe('media://localhost/uploads/cas/a.png');
  });

  it('keeps relative paths unchanged in the browser', () => {
    setRuntime(false, 'Mozilla/5.0 (Linux; Android 15)');
    expect(
      TestBed.inject(PLATFORM).mediaUrl.assetUrl('/uploads/cas/a.png'),
    ).toBe('/uploads/cas/a.png');
  });

  it('maps a native chat image onto the thumbnail protocol path', () => {
    setRuntime(true, 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36');
    expect(
      TestBed.inject(PLATFORM).mediaUrl.chatThumbnailUrl(
        '/uploads/msg-assets/aa/bb/photo.jpg',
      ),
    ).toBe('http://media.localhost/uploads/thumbnails/aa/bb/photo.jpg');
  });

  it('keeps browser and optimistic image URLs unchanged', () => {
    setRuntime(false, 'Mozilla/5.0 (Linux; Android 15)');
    expect(
      TestBed.inject(PLATFORM).mediaUrl.chatThumbnailUrl(
        '/uploads/msg-assets/aa/bb/photo.jpg',
      ),
    ).toBe('/uploads/thumbnails/aa/bb/photo.jpg');
    expect(
      TestBed.inject(PLATFORM).mediaUrl.chatThumbnailUrl('blob:test'),
    ).toBe('blob:test');
  });

  it('extracts only a canonical CAS digest and builds the Android local-thumbnail URL', () => {
    setRuntime(true, 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36');
    const digest = 'ab'.repeat(32);
    const path = `/uploads/msg-assets/ab/ab/${digest}?threadId=1&seq=6`;
    expect(videoCasDigest(path)).toBe(digest);
    expect(TestBed.inject(PLATFORM).mediaUrl.chatThumbnailUrl(path)).toBe(
      `http://media.localhost${path.replace('/msg-assets/', '/thumbnails/')}`,
    );
  });

  it('does not invent an identity for a non-CAS video URL', () => {
    setRuntime(true, 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36');
    expect(videoCasDigest('https://cdn.example/video.mp4')).toBeNull();
    expect(
      videoCasDigest(`/uploads/msg-assets/aa/bb/${'ab'.repeat(32)}`),
    ).toBeNull();
    expect(
      videoCasDigest(
        `/uploads/msg-assets/ab/ab/${'ab'.repeat(32)}?threadId=0&seq=6`,
      ),
    ).toBeNull();
  });
});
