import type { ThreadAuthor } from '../../../../shared/thread-author';

export interface CommittedHead {
  threadId: number;
  threadFeedId: number;
  seq: number;
  author: ThreadAuthor;
}

/** Executor completion coordinates, never uncommitted server targets. */
export interface CommittedThreadFeed {
  userId: number;
  feedId: number;
  heads?: readonly CommittedHead[];
}
