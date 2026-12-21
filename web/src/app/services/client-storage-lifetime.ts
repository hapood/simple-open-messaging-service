import { signal } from '@angular/core';
import { filter, Subject, type Subscription } from 'rxjs';
import type { CommittedThreadFeed } from './committed-feed-contract';
import type { NotificationTargetChange } from './notification-descriptor.model';
import type { GroupMetaCommitPatch } from './group-meta-model';
import type { StoredSendTask } from './send-outbox-storage';
import {
  ClientCacheBinding,
  AccountCacheEndedError,
  type ProfileWake,
  type ProfileNamespacePairKey,
  type AccountInvalidationSource,
} from './client-storage.types';
/** Host-neutral renderer admission and publication ports. No database or executor is created here. */
export abstract class ClientStorageLifetime {
  protected readonly messageDbCommitted = new Subject<{
    userId: number;
    threadId: number;
  }>();

  readonly messageDbCommitted$ = this.messageDbCommitted
    .asObservable()
    .pipe(filter(() => !this.appDataEnded));

  protected readonly workerFailed = new Subject<void>();

  readonly workerFailed$ = this.workerFailed
    .asObservable()
    .pipe(filter(() => !this.appDataEnded));

  protected readonly notificationTargetChanges =
    new Subject<NotificationTargetChange>();

  readonly notificationTargetChanges$ = this.notificationTargetChanges
    .asObservable()
    .pipe(filter(() => !this.appDataEnded));

  protected readonly profileWake = new Subject<ProfileWake>();

  readonly profileWake$ = this.profileWake
    .asObservable()
    .pipe(filter(() => !this.appDataEnded));

  protected readonly tombstoneCommitted = new Subject<{
    threadId: number;
    deletions: Array<{
      seq: number;
      type: 'USER_RETRACTION' | 'MODERATION_REMOVAL';
    }>;
  }>();

  readonly tombstoneCommitted$ = this.tombstoneCommitted
    .asObservable()
    .pipe(filter(() => !this.appDataEnded));

  protected threadFeedCompletionSink:
    | ((commit: CommittedThreadFeed) => void)
    | undefined;

  bindThreadFeedCompletionSink(
    sink: (commit: CommittedThreadFeed) => void,
  ): void {
    if (this.threadFeedCompletionSink)
      throw new Error('Thread feed completion port already bound');
    this.threadFeedCompletionSink = sink;
  }

  protected deliverThreadFeedCompletion(commit: CommittedThreadFeed): void {
    // Account-scoping belongs to the consuming session scope, not the storage.
    if (this.appDataEnded) return;
    if (!this.threadFeedCompletionSink)
      throw new Error('Thread feed completion port is not bound');
    this.threadFeedCompletionSink(commit);
  }

  protected readonly groupMetaCommitted = new Subject<{
    userId: number;
    threadIds: number[];
    patches: GroupMetaCommitPatch[];
  }>();

  readonly groupMetaCommitted$ = this.groupMetaCommitted
    .asObservable()
    .pipe(filter(() => !this.appDataEnded));

  protected readonly stateFeedCommitted = new Subject<{ userId: number }>();

  readonly stateFeedCommitted$ = this.stateFeedCommitted
    .asObservable()
    .pipe(filter(() => !this.appDataEnded));

  protected readonly profileNamespaceWake = new Subject<
    ProfileNamespacePairKey[]
  >();

  readonly profileNamespaceWake$ = this.profileNamespaceWake
    .asObservable()
    .pipe(filter(() => !this.appDataEnded));

  protected binding = new ClientCacheBinding(false);

  protected appDataSignal: AbortSignal | undefined;

  protected readonly endAppData = () => {
    this.retireBinding();
  };

  protected currentUserId: string | null = null;

  get numericUserId(): number | null {
    return this.currentUserId === null ? null : Number(this.currentUserId);
  }

  readonly ready = signal(false);

  protected readonly sessionInvalidation?: Subscription;

  bindAppDataLifetime(signal: AbortSignal): void {
    if (this.appDataSignal === signal) return;
    this.appDataSignal = signal;
    signal.addEventListener('abort', this.endAppData, { once: true });
    if (signal.aborted) this.endAppData();
  }

  protected activateBinding(): void {
    if (this.rendererEnded) return;
    this.binding = new ClientCacheBinding(true);
  }

  protected isStaleBinding(binding: ClientCacheBinding): boolean {
    return binding !== this.binding || binding.ended;
  }

  protected requireAdmittedBinding(): ClientCacheBinding {
    const binding = this.binding;
    if (!binding.admitted || binding.ended) throw new AccountCacheEndedError();
    return binding;
  }

  protected assertAppDataActive(): void {
    if (this.rendererEnded) throw new AccountCacheEndedError();
  }

  protected get appDataEnded(): boolean {
    return this.rendererEnded;
  }

  protected get rendererEnded(): boolean {
    return this.appDataSignal?.aborted ?? false;
  }

  protected async fenceRenderer<T>(operation: () => Promise<T>): Promise<T> {
    this.assertAppDataActive();
    const result = await operation();
    this.assertAppDataActive();
    return result;
  }

  protected async runMessageOperation<T>(
    operation: () => Promise<T>,
    lifetime?: AbortSignal,
  ): Promise<T> {
    return this.runAccountOperation(async () => {
      if (lifetime?.aborted) throw new Error('message cache lifetime expired');
      return operation();
    });
  }

  protected async runAccountOperation<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    this.requireAdmittedBinding();
    return operation();
  }

  protected validatePendingSend(task: StoredSendTask): void {
    const item = task.item;
    const files =
      item.type === 'GALLERY' ? item.files : 'file' in item ? [item.file] : [];
    if (files.some((file) => !file.path || 'blob' in file))
      throw new Error('pending send requires attachment paths, not file bytes');
  }
  constructor(lifecycle?: AccountInvalidationSource) {
    this.sessionInvalidation = lifecycle?.invalidated$.subscribe(() =>
      this.retireBinding(),
    );
  }
  protected retireBinding(): void {
    this.onBindingRetired();
    this.binding.retire();
    this.binding = new ClientCacheBinding(false);
    this.ready.set(false);
  }
  protected onBindingRetired(): void {}
  abstract close(): Promise<void>;
  dispose(): void {
    this.appDataSignal?.removeEventListener('abort', this.endAppData);
    this.sessionInvalidation?.unsubscribe();
    void this.close();
  }
}
