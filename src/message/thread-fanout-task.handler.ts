import {
  accountThreadFanoutScope,
  parseAccountThreadFanoutTarget,
} from './account-thread-fanout-task.js';
import {
  Injectable,
  Logger,
  type OnModuleInit,
  type OnModuleDestroy,
} from '@nestjs/common';
import { AccountThreadStateService } from '../account-thread-state/account-thread-state.service.js';
import { ThreadFeedService } from './thread-feed.service.js';
import { SseService } from '../gateway/sse.service.js';
import { DurableTaskDispatcherService } from '../durable-task/durable-task-dispatcher.service.js';
import { DurableTaskType } from '../durable-task/durable-task.constants.js';
import type { DurableTask } from '../durable-task/durable-task.types.js';
import { PushService } from '../push/push.service.js';
import { ClientStateFeedService } from '../client-state-feed/client-state-feed.service.js';
import {
  parseThreadFanoutTarget,
  parseThreadMetaFanoutTarget,
  parseThreadTombFanoutTarget,
  threadFanoutScope,
} from './thread-fanout-task.js';
import {
  ThreadFanoutProgressService,
  type ThreadFanoutProjection,
} from './thread-fanout-progress.service.js';

const FANOUT_YIELD_WINDOW = 50;

/** Durable database projection with lossy post-commit SSE and push hints.
 * Network delivery is not part of the task's completion condition. */
@Injectable()
export class ThreadFanoutTaskHandler implements OnModuleInit, OnModuleDestroy {
  private unregister: Array<() => void> = [];
  private readonly logger = new Logger(ThreadFanoutTaskHandler.name);

  constructor(
    private readonly dispatcher: DurableTaskDispatcherService,
    private readonly participants: AccountThreadStateService,
    private readonly feed: ThreadFeedService,
    private readonly push: PushService,
    private readonly progress: ThreadFanoutProgressService,
    private readonly sse: SseService,
    private readonly clientStateFeed: ClientStateFeedService,
  ) {}

  onModuleInit(): void {
    this.unregister.push(
      this.dispatcher.register({
        taskType: DurableTaskType.FAN_OUT_THREAD_CONTENT,
        execute: (task) => this.execute(task),
      }),
      this.dispatcher.register({
        taskType: DurableTaskType.FAN_OUT_THREAD_TOMB,
        execute: (task) => this.executeTomb(task),
      }),
      this.dispatcher.register({
        taskType: DurableTaskType.FAN_OUT_THREAD_META,
        execute: (task) => this.executeMeta(task),
      }),
      this.dispatcher.register({
        taskType: DurableTaskType.FAN_OUT_ACCOUNT_THREAD_CONTENT,
        execute: (task) => this.executeAccount(task),
      }),
    );
  }

  onModuleDestroy(): void {
    for (const unregister of this.unregister) unregister();
  }

  async execute(task: DurableTask): Promise<void> {
    const target = parseThreadFanoutTarget(task.payload);
    if (
      task.kind !== 'PROJECTION' ||
      task.scopeType !== 'THREAD' ||
      task.taskType !== DurableTaskType.FAN_OUT_THREAD_CONTENT ||
      task.scopeKey !==
        threadFanoutScope(
          DurableTaskType.FAN_OUT_THREAD_CONTENT,
          target.threadId,
        )
    ) {
      throw new Error('Thread fanout task scope mismatch');
    }
    const checkpoint = await this.progress.read(task.id);
    if (checkpoint.phase === 'DONE') return;
    if (checkpoint.phase === 'FEED') {
      const audience = (
        await this.participants.getActiveParticipantUserIds(target.threadId)
      )
        .map((member) => member.userId)
        .filter((id) => id > checkpoint.afterAccountId)
        .sort((a, b) => a - b);
      for (
        let start = 0;
        start < audience.length;
        start += FANOUT_YIELD_WINDOW
      ) {
        if (await this.progress.yieldToNewer(task.id, target)) return;
        for (const userId of audience.slice(
          start,
          start + FANOUT_YIELD_WINDOW,
        )) {
          const projected = await this.progress.projectActiveAccount(
            task.id,
            target,
            userId,
          );
          void this.wakeBatch(projected).catch((error: unknown) => {
            this.logger.warn(
              `Thread notification hint failed: ${String(error)}`,
            );
          });
        }
      }
    }
    await this.progress.save(task.id, { phase: 'DONE', afterAccountId: 0 });
  }

  private async executeTomb(task: DurableTask): Promise<void> {
    const target = parseThreadTombFanoutTarget(task.payload);
    if (
      task.kind !== 'PROJECTION' ||
      task.scopeType !== 'THREAD' ||
      task.taskType !== DurableTaskType.FAN_OUT_THREAD_TOMB ||
      task.scopeKey !==
        threadFanoutScope(DurableTaskType.FAN_OUT_THREAD_TOMB, target.threadId)
    ) {
      throw new Error('Thread tomb fanout task scope mismatch');
    }
    const checkpoint = await this.progress.read(task.id);
    if (checkpoint.phase === 'DONE') return;
    if (checkpoint.phase === 'FEED') {
      const audience = (
        await this.participants.getActiveParticipantUserIds(target.threadId)
      )
        .map((member) => member.userId)
        .filter((id) => id > checkpoint.afterAccountId)
        .sort((a, b) => a - b);
      for (
        let start = 0;
        start < audience.length;
        start += FANOUT_YIELD_WINDOW
      ) {
        if (await this.progress.yieldTombToNewer(task.id, target)) return;
        for (const userId of audience.slice(
          start,
          start + FANOUT_YIELD_WINDOW,
        )) {
          const updates = await this.progress.projectActiveTombAccount(
            task.id,
            target,
            userId,
          );
          this.clientStateFeed.notifyFeedUpdates(updates);
        }
      }
    }
    await this.progress.save(task.id, { phase: 'DONE', afterAccountId: 0 });
  }

  private async executeMeta(task: DurableTask): Promise<void> {
    const target = parseThreadMetaFanoutTarget(task.payload);
    if (
      task.kind !== 'PROJECTION' ||
      task.scopeType !== 'THREAD' ||
      task.taskType !== DurableTaskType.FAN_OUT_THREAD_META ||
      task.scopeKey !==
        threadFanoutScope(DurableTaskType.FAN_OUT_THREAD_META, target.threadId)
    ) {
      throw new Error('Thread meta fanout task scope mismatch');
    }
    const checkpoint = await this.progress.read(task.id);
    if (checkpoint.phase === 'DONE') return;
    if (checkpoint.phase === 'FEED') {
      const audience = (
        await this.participants.getActiveParticipantUserIds(target.threadId)
      )
        .map((member) => member.userId)
        .filter((id) => id > checkpoint.afterAccountId)
        .sort((a, b) => a - b);
      for (
        let start = 0;
        start < audience.length;
        start += FANOUT_YIELD_WINDOW
      ) {
        if (await this.progress.yieldMetaToNewer(task.id, target)) return;
        for (const userId of audience.slice(
          start,
          start + FANOUT_YIELD_WINDOW,
        )) {
          const updates = await this.progress.projectActiveMetaAccount(
            task.id,
            target,
            userId,
          );
          this.clientStateFeed.notifyFeedUpdates(updates);
        }
      }
    }
    await this.progress.save(task.id, { phase: 'DONE', afterAccountId: 0 });
  }

  private async executeAccount(task: DurableTask): Promise<void> {
    const target = parseAccountThreadFanoutTarget(task.payload);
    if (
      task.kind !== 'PROJECTION' ||
      task.scopeType !== 'THREAD' ||
      task.taskType !== DurableTaskType.FAN_OUT_ACCOUNT_THREAD_CONTENT ||
      task.scopeKey !==
        accountThreadFanoutScope(target.threadId, target.accountId)
    )
      throw new Error('Account thread fanout task scope mismatch');
    if ((await this.progress.read(task.id)).phase === 'DONE') return;
    const { projected, clientUpdates } = await this.progress.projectAccount(
      task.id,
      target,
    );
    // This single-account tomb wake already covers any earlier projection
    // in the same transaction, including completion and preview changes.
    if (!clientUpdates.some(({ kind }) => kind === 'thread-tomb-head'))
      await this.wakeBatch(projected);
    this.clientStateFeed.notifyFeedUpdates(clientUpdates);
  }

  /** Best-effort hints. A process restart during the five-second window drops
   * this in-memory push round; the committed feed remains recoverable. */
  private async wakeBatch(projected: ThreadFanoutProjection[]): Promise<void> {
    const heads = await Promise.all(
      projected.map(async (result) => ({
        ...result,
        feedId: await this.feed.readEndId(result.userId),
      })),
    );
    // SSE failure must not suppress the independently scheduled Push fallback.
    for (const {
      userId,
      feedId,
      synchronizationCompleted,
      notificationPreviewChanged,
    } of heads) {
      try {
        this.sse.onThreadFeedUpdated(userId, {
          threadFeedEndId: feedId,
          notificationRelevant:
            synchronizationCompleted === true || notificationPreviewChanged,
        });
      } catch (error) {
        this.logger.warn(`Thread SSE hint failed: ${String(error)}`);
      }
      if (synchronizationCompleted === true || notificationPreviewChanged) {
        try {
          await this.push.enqueueForMessage([
            { userId, threadFeedEndId: feedId },
          ]);
        } catch (error) {
          this.logger.warn(`Thread push hint failed: ${String(error)}`);
        }
      }
    }
  }
}
