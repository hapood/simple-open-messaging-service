import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DiagnosticsReportService } from './diagnostics-report.service';
import { ClientCompatService } from './client-compat.service';
import { PLATFORM } from './platform-bridge';
import { bootstrapPlatform } from './platform/platform.factory';
import type { PlatformDiagnostics } from './platform/diagnostics';
import { appVersion } from '../version';

describe('DiagnosticsReportService capability delegation', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('captures the capability and manifest before flushing, then delegates upload', async () => {
    const upload = vi.fn().mockResolvedValue(42);
    const successor = vi.fn();
    let diagnostics: PlatformDiagnostics = {
      setLogging: vi.fn().mockResolvedValue(undefined),
      sources: ['rust'],
      readLog: vi.fn(),
      upload,
    };
    const platform = {
      ...bootstrapPlatform(),
      kind: 'desktop' as const,
      origin: { apiOrigin: () => 'https://example.test' },
      get diagnostics() {
        return diagnostics;
      },
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM, useValue: platform },
        {
          provide: ClientCompatService,
          useValue: { status: () => ({ serverVersion: 'server-test' }) },
        },
      ],
    });
    const service = TestBed.inject(DiagnosticsReportService);
    expect(service.buildManifest(123)).toEqual({
      app: appVersion,
      server: 'server-test',
      platform: 'desktop',
      origin: 'https://example.test',
      at: 123,
    });
    const pending = service.upload();
    expect(upload).not.toHaveBeenCalled();
    diagnostics = { setLogging: vi.fn().mockResolvedValue(undefined), sources: [], readLog: vi.fn(), upload: successor };
    await expect(pending).resolves.toBe(42);
    expect(upload).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        platform: 'desktop',
        origin: 'https://example.test',
        server: 'server-test',
      }),
    );
    expect(successor).not.toHaveBeenCalled();
  });

  it('propagates rejected uploads to callers', async () => {
    const error = new Error('offline');
    TestBed.configureTestingModule({
      providers: [
        {
          provide: PLATFORM,
          useValue: {
            kind: 'browser',
            origin: { apiOrigin: () => '' },
            diagnostics: { upload: vi.fn().mockRejectedValue(error) },
          },
        },
        { provide: ClientCompatService, useValue: { status: () => null } },
      ],
    });
    const service = TestBed.inject(DiagnosticsReportService);
    expect(service.buildManifest(1).platform).toBe('web');
    await expect(service.upload()).rejects.toBe(error);
  });
});
