import { inject, Injectable } from '@angular/core';
import { Overlay, OverlayRef } from '@angular/cdk/overlay';
import { ComponentPortal } from '@angular/cdk/portal';
import type { QrScannerComponent } from '../components/qr-scanner/qr-scanner.component';

type ScannerOutcome =
  | { readonly kind: 'result'; readonly content: string | null }
  | { readonly kind: 'failure'; readonly error: unknown };

/**
 * Opens the hybrid QR scanner as a fullscreen CDK overlay and resolves with the decoded content.
 *
 * "Hybrid" = the native barcode-scanner plugin owns the camera (CameraX + ML Kit) but renders it BEHIND a
 * transparent WebView (`windowed: true`), so a normal Angular component ({@link QrScannerComponent}) draws
 * the scan UI on top of the live feed — native camera performance + a themed, i18n Angular chrome. This
 * service owns only the overlay lifecycle and the promise that `linkDevice()` awaits; the component owns the
 * scan() promise, the permission flow, the hardware-back hook, and the UI.
 *
 * While open, a global `html.qr-scanning` class (web/src/styles.scss) hides the app behind and makes `<body>`
 * transparent so the camera is visible through the overlay's cutout. The overlay uses global positioning,
 * scroll blocking and disposal on navigation. Its lifetime is promise-driven rather than controlled by
 * the dialog stack: the scan returns a value and is not part of chat navigation.
 *
 * Android-only in practice: reached solely from Settings → Devices → Link a device, which is gated by
 * `isAndroidNative()`, and the scanner component (which imports the plugin) is lazy-loaded here so browser /
 * desktop bundles never load it.
 */
@Injectable({ providedIn: 'root' })
export class QrScannerService {
  private readonly overlay = inject(Overlay);
  private ref: OverlayRef | null = null;
  /** Subscriptions to the component's outputs — torn down on dispose so a late plugin callback can't reach a
   *  settled promise. Duck-typed (Angular `output().subscribe()` returns OutputRefSubscription, not an rxjs
   *  Subscription). */
  private subs: { unsubscribe(): void }[] = [];
  /** The in-flight promise, also the re-entrancy guard (a second open() while open returns the same one). */
  private inflight: Promise<string | null> | null = null;
  private resolveFn: ((v: string | null) => void) | null = null;
  private rejectFn: ((e: unknown) => void) | null = null;

  /**
   * Open the scanner; resolve with the decoded QR content, or `null` if the user cancelled (Cancel / hardware
   * back / Esc). Rejects on an unexpected scan failure (camera/ML Kit/lazy-load error) so the caller can
   * surface a toast. Re-entering while already open returns the in-flight promise (no second overlay).
   */
  async open(): Promise<string | null> {
    if (this.inflight) return this.inflight;
    this.inflight = this.doOpen();
    try {
      return await this.inflight;
    } finally {
      this.inflight = null;
    }
  }

  private async doOpen(): Promise<string | null> {
    // Lazy-load the component so the plugin (and this UI) stay out of the browser/desktop bundle — the same
    // discipline linkDevice() used when it imported the plugin directly.
    const { QrScannerComponent } = await import('../components/qr-scanner/qr-scanner.component');
    const ref = this.overlay.create({
      positionStrategy: this.overlay.position().global().top('0').left('0'),
      scrollStrategy: this.overlay.scrollStrategies.block(),
      disposeOnNavigation: true,
      panelClass: 'qr-scan-pane',
    });
    this.ref = ref;
    document.documentElement.classList.add('qr-scanning');

    // Establish settlement before mounting: attach or initial rendering can fail.
    // Every admitted overlay must release its resources through the same path.
    const done = new Promise<string | null>((resolve, reject) => {
      this.resolveFn = resolve;
      this.rejectFn = reject;
    });
    try {
      const cmp = ref.attach(new ComponentPortal(QrScannerComponent));
      const inst = cmp.instance;
      this.subs.push(inst.scanned.subscribe((content) => this.finish({ kind: 'result', content })));
      this.subs.push(inst.close.subscribe(() => this.finish({ kind: 'result', content: null })));
      this.subs.push(inst.failed.subscribe((err) => this.finish({ kind: 'failure', error: err })));
      this.subs.push(ref.detachments().subscribe(() => this.onDetach()));
      cmp.changeDetectorRef.detectChanges(); // zoneless: drive the first render
    } catch (error) {
      this.finish({ kind: 'failure', error });
    }
    return done;
  }

  /** Settle the promise (content on success, null on cancel) or reject (failure); idempotent. */
  private finish(outcome: ScannerOutcome): void {
    const resolve = this.resolveFn;
    const reject = this.rejectFn;
    if (!resolve || !reject) return; // already settled (a late callback after dispose)
    this.resolveFn = null;
    this.rejectFn = null;
    try {
      this.dispose();
    } catch (cleanupError) {
      reject(outcome.kind === 'failure'
        ? new AggregateError([outcome.error, cleanupError], 'Scanner failed during cleanup')
        : cleanupError);
      return;
    }
    if (outcome.kind === 'failure') reject(outcome.error);
    else resolve(outcome.content);
  }

  /** The CDK overlay detached on its own (disposeOnNavigation fired while scanning) — settle as a cancel. */
  private onDetach(): void {
    this.ref = null;
    document.documentElement.classList.remove('qr-scanning');
    this.finish({ kind: 'result', content: null });
  }

  private dispose(): void {
    const subscriptions = this.subs;
    const ref = this.ref;
    this.subs = [];
    this.ref = null;
    const errors: unknown[] = [];
    for (const subscription of subscriptions) {
      try {
        subscription.unsubscribe();
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      ref?.dispose();
    } catch (error) {
      errors.push(error);
    } finally {
      document.documentElement.classList.remove('qr-scanning');
    }
    if (errors.length) throw new AggregateError(errors, 'Scanner overlay cleanup failed');
  }
}
