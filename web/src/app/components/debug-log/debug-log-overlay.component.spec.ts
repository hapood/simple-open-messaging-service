import type { Mock } from 'vitest';
import { provideZonelessChangeDetection } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PLATFORM } from '../../services/platform-bridge';
import type { PlatformDiagnostics } from '../../services/platform/diagnostics';
import { DiagnosticsReportService } from '../../services/diagnostics-report.service';
import { DebugLogOverlayComponent } from './debug-log-overlay.component';

describe('DebugLogOverlayComponent native tails', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('captures one capability for both sources even if the host changes during a read', async () => {
    const successorRead = vi.fn();
    const successor: PlatformDiagnostics = {
      sources: ['rust', 'kotlin'],
      readLog: successorRead,
      upload: vi.fn(),
      setLogging: vi.fn(async () => undefined),
    };
    const readLog = vi.fn(async () => {
      diagnostics = successor;
      return { path: '', content: '' };
    });
    let diagnostics: PlatformDiagnostics = {
      sources: ['rust', 'kotlin'],
      readLog,
      upload: vi.fn(),
      setLogging: vi.fn(async () => undefined),
    };
    TestBed.configureTestingModule({
      imports: [DebugLogOverlayComponent],
      providers: [
        {
          provide: PLATFORM,
          useValue: {
            get diagnostics() {
              return diagnostics;
            },
          },
        },
        { provide: DiagnosticsReportService, useValue: { upload: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(DebugLogOverlayComponent);
    await fixture.whenStable();
    expect(readLog.mock.calls).toHaveLength(2);
    expect(successorRead).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it.each([
    { sources: [] },
    { sources: ['rust'] },
    { sources: ['rust', 'kotlin'] },
  ] satisfies { sources: PlatformDiagnostics['sources'] }[])(
    'reads only supported sources $sources through the injected capability',
    async ({ sources }) => {
      const readLog = vi.fn().mockResolvedValue({ path: '', content: '' });
      const diagnostics: PlatformDiagnostics = {
        sources,
        readLog,
        upload: vi.fn(),
        setLogging: vi.fn(async () => undefined),
      };
      TestBed.configureTestingModule({
        imports: [DebugLogOverlayComponent],
        providers: [
          { provide: PLATFORM, useValue: { diagnostics } },
          { provide: DiagnosticsReportService, useValue: { upload: vi.fn() } },
        ],
      });
      const fixture = TestBed.createComponent(DebugLogOverlayComponent);
      await fixture.whenStable();
      expect(readLog.mock.calls).toEqual(
        sources.map((source) => [source, 2000]),
      );
      fixture.destroy();
    },
  );
});

describe('DebugLogOverlayComponent diagnostics upload', () => {
  let fixture: ComponentFixture<DebugLogOverlayComponent>;
  let reports: { upload: Mock };

  beforeEach(async () => {
    reports = {
      upload: vi.fn().mockName('DiagnosticsReportService.upload'),
    };
    await TestBed.configureTestingModule({
      imports: [DebugLogOverlayComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: DiagnosticsReportService, useValue: reports },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(DebugLogOverlayComponent);
    Object.defineProperty(fixture.componentInstance, 'rustAvailable', {
      value: true,
    });
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('requires confirmation before uploading a full diagnostic bundle', () => {
    fixture.componentInstance.beginUpload();
    fixture.detectChanges();

    expect(reports.upload).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('may contain URLs');
    expect(fixture.nativeElement.textContent).toContain('Confirm upload');
  });

  it('shows the report id after a successful upload', async () => {
    reports.upload.mockResolvedValue(42);
    fixture.componentInstance.beginUpload();
    await fixture.componentInstance.uploadReport();

    expect(reports.upload).toHaveBeenCalledTimes(1);

    expect(reports.upload).toHaveBeenCalledWith();
    expect(fixture.componentInstance.uploadState()).toBe('idle');
    expect(fixture.componentInstance.actionNotice()).toContain('#42');
  });

  it('reports a retained retry bundle when upload fails', async () => {
    reports.upload.mockRejectedValue(new Error('offline'));
    fixture.componentInstance.beginUpload();
    await fixture.componentInstance.uploadReport();

    expect(fixture.componentInstance.uploadState()).toBe('idle');
    expect(fixture.componentInstance.actionNotice()).toContain(
      'retained for retry',
    );
  });
});
