/** Business wake protocol. Transport adapters own any platform-specific encoding. */
export type FeedWakePayload =
  | { type: 'NEW_MESSAGE'; threadFeedEndId: number }
  | ({ type: 'REQUEST_ATTENTION' } & (
      | { stateFeedEndId: number }
      | { threadFeedEndId: number }
      | { stateFeedEndId: number; threadFeedEndId: number }
    ));

export type PushWakePayload = FeedWakePayload |
  { type: 'PUSH_HEALTH_PROBE'; probeId: string; ts: number };
