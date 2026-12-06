export type PlatformId = 'macos' | 'windows' | 'linux' | 'android';

export interface DownloadLink {
  readonly label: string;
  readonly href: string;
}

export interface PlatformDownload {
  readonly id: PlatformId;
  readonly name: string;
  readonly desc: string;
  readonly primaryHref: string;
  readonly links: readonly DownloadLink[];
}

export const RELEASE_TAG = 'v0.1.0-alpha.2';
const RELEASE_BASE = `https://github.com/hapood/simple-open-messaging-service/releases/download/${RELEASE_TAG}`;

export const PLATFORM_DOWNLOADS: readonly PlatformDownload[] = [
  {
    id: 'macos',
    name: 'macOS',
    desc: 'Apple Silicon & Intel (Universal)',
    primaryHref: `${RELEASE_BASE}/SOMS-0.1.0-alpha.2-universal.dmg`,
    links: [
      {
        label: 'Universal .dmg',
        href: `${RELEASE_BASE}/SOMS-0.1.0-alpha.2-universal.dmg`,
      },
    ],
  },
  {
    id: 'windows',
    name: 'Windows',
    desc: 'Windows 10 / 11 installer',
    primaryHref: `${RELEASE_BASE}/SOMS-0.1.0-alpha.2-windows-x86_64-setup.exe`,
    links: [
      {
        label: 'x64 (.exe)',
        href: `${RELEASE_BASE}/SOMS-0.1.0-alpha.2-windows-x86_64-setup.exe`,
      },
      {
        label: 'ARM64 (.exe)',
        href: `${RELEASE_BASE}/SOMS-0.1.0-alpha.2-windows-arm64-setup.exe`,
      },
    ],
  },
  {
    id: 'linux',
    name: 'Linux',
    desc: 'x86_64 packages',
    primaryHref: `${RELEASE_BASE}/SOMS-0.1.0-alpha.2-x86_64.AppImage`,
    links: [
      {
        label: 'AppImage',
        href: `${RELEASE_BASE}/SOMS-0.1.0-alpha.2-x86_64.AppImage`,
      },
      {
        label: '.deb',
        href: `${RELEASE_BASE}/SOMS-0.1.0-alpha.2-x86_64.deb`,
      },
    ],
  },
  {
    id: 'android',
    name: 'Android',
    desc: 'Native APK',
    primaryHref: `${RELEASE_BASE}/soms-0.1.0-alpha.2-arm64-v8a.apk`,
    links: [
      {
        label: 'arm64-v8a',
        href: `${RELEASE_BASE}/soms-0.1.0-alpha.2-arm64-v8a.apk`,
      },
      {
        label: 'armeabi-v7a',
        href: `${RELEASE_BASE}/soms-0.1.0-alpha.2-armeabi-v7a.apk`,
      },
      {
        label: 'x86_64',
        href: `${RELEASE_BASE}/soms-0.1.0-alpha.2-x86_64.apk`,
      },
    ],
  },
];

export function detectPlatform(): PlatformDownload | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) {
    return PLATFORM_DOWNLOADS.find((p) => p.id === 'android') ?? null;
  }
  if (/Macintosh|Mac OS X/i.test(ua) && !/iPhone|iPad|iPod/i.test(ua)) {
    return PLATFORM_DOWNLOADS.find((p) => p.id === 'macos') ?? null;
  }
  if (/Windows/i.test(ua)) {
    return PLATFORM_DOWNLOADS.find((p) => p.id === 'windows') ?? null;
  }
  if (/Linux/i.test(ua)) {
    return PLATFORM_DOWNLOADS.find((p) => p.id === 'linux') ?? null;
  }
  return null;
}
