import { computed, Injectable, OnDestroy, signal } from '@angular/core';
import type { DatabaseInitFailureKind } from './session/database-init-failure';

export type LaunchMode = 'pending' | 'brand-intro' | 'ready';
export type StartupStage =
  | 'preparing'
  | 'session'
  | 'config'
  | 'threads'
  | 'interface'
  | 'failed';

/** Gates routed UI while browser session admission is still being restored. */
@Injectable({ providedIn: 'root' })
export class SessionStartupService implements OnDestroy {
  readonly restoring = signal(false);
  readonly failed = signal(false);
  readonly retryIn = signal<number | null>(null);
  private readonly recovery = signal<{
    kind: DatabaseInitFailureKind;
    scope: 'cache' | 'frontend';
    retry: boolean;
    rebuilding: boolean;
  } | null>(null);
  readonly databaseRecovery = this.recovery.asReadonly();
  readonly databaseFailure = computed(() => {
    const state = this.recovery();
    return state && !state.rebuilding ? state.kind : null;
  });
  readonly launchMode = signal<LaunchMode>('pending');
  readonly stage = signal<StartupStage>('preparing');
  private databaseChoice?: (choice: 'rebuild' | 'exit') => void;
  private retryAction?: () => void;
  private releaseRetry?: () => void;
  private destroyed = false;

  ngOnDestroy(): void {
    this.destroyed = true;
    this.finishDatabaseRecovery();
    this.releaseRetry?.();
  }

  setLaunchMode(mode: LaunchMode): void {
    if (!this.destroyed) this.launchMode.set(mode);
  }

  setStage(stage: StartupStage): void {
    if (!this.destroyed) this.stage.set(stage);
  }

  /** Presentation failures must close the same gate as restoration failures. */
  fail(): void {
    if (this.destroyed) return;
    this.releaseRetry?.();
    this.finishDatabaseRecovery();
    this.failed.set(true);
    this.stage.set('failed');
    this.launchMode.set('pending');
    this.restoring.set(true);
  }

  retryNow(): void {
    this.retryAction?.();
  }

  /** Pause restoration until the user explicitly chooses on the launch surface. */
  decideDatabase(
    kind: DatabaseInitFailureKind,
    scope: 'cache' | 'frontend',
    retry = false,
  ): Promise<'rebuild' | 'exit'> {
    if (this.destroyed) return Promise.resolve('exit');
    this.finishDatabaseRecovery();
    this.recovery.set({ kind, scope, retry, rebuilding: false });
    return new Promise((resolve) => {
      this.databaseChoice = resolve;
    });
  }

  answerDatabase(choice: 'rebuild' | 'exit'): void {
    const answer = this.databaseChoice;
    const state = this.recovery();
    if (!answer || !state) return;
    this.databaseChoice = undefined;
    this.recovery.set(
      choice === 'rebuild' ? { ...state, rebuilding: true } : null,
    );
    answer(choice);
  }

  finishDatabaseRecovery(): void {
    this.databaseChoice?.('exit');
    this.databaseChoice = undefined;
    this.recovery.set(null);
  }

  /** Attach only a backoff wake-up; never interrupt an in-flight handshake. */
  offerRetry(delay: number, retry: () => void): () => void {
    if (this.destroyed) return () => {};
    this.releaseRetry?.();
    const deadline = Date.now() + delay;
    this.retryAction = retry;
    this.retryIn.set(delay);
    const timer = setInterval(
      () => this.retryIn.set(Math.max(0, deadline - Date.now())),
      250,
    );
    const release = () => {
      clearInterval(timer);
      if (this.retryAction === retry) {
        this.retryAction = undefined;
        this.retryIn.set(null);
      }
    };
    this.releaseRetry = release;
    return release;
  }

  async run(restore: () => Promise<void>): Promise<void> {
    if (this.destroyed) return;
    this.restoring.set(true);
    this.failed.set(false);
    this.stage.set('session');
    try {
      await restore();
    } catch (error) {
      this.fail();
      console.error('[session] startup failed', error);
      // Fail closed: do not mount routed business UI after unexpected startup failure.
      return;
    }
    if (!this.destroyed && !this.failed()) this.restoring.set(false);
  }
}
