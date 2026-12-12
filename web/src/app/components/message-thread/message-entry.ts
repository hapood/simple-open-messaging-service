/** Business intent is explicit; absent parameters never select an entry mode. */
export type MessageWindowScenario =
  | { kind: 'openConversation' }
  | {
      kind: 'jumpToMessage';
      messageSeq: number;
      anchor: 'top' | 'center' | 'bottom';
      highlight?: boolean;
    }
  | { kind: 'goToLatest' };

