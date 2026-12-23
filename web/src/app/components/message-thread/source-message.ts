import type { HistoryAnchor } from '../../../../../shared/quote-chain';
import { parseClientMessageQuote } from '../../../../../shared/client-message-quote';
import { parseSystemMessageContent } from '../../../../../shared/system-message-content';
import { parseMedia, contextualMediaUrl } from '../message-cards/media-content';
import { parseTextMessageContent } from '../../../../../shared/text-message-content';
import type { Message } from '../../services/model';
import { parseContactCard, parseLinkCard } from '../message-cards/card-content';
import { parseForwardCard } from '../message-cards/forward-row/forward-card';

/** Keep the committed coordinates and metadata, replacing only the wire envelope. */
export function parseSourceMessage(message: Message) {
  const { contentType, content, ...fields } = message;
  const quote = parseClientMessageQuote(content);
  const quoteTarget: HistoryAnchor | undefined = !quote ? undefined : quote.namespaceId === 0
    ? {kind:'local',seq:quote.originSeq} : {kind:'origin',...quote};
  const metadata: typeof fields & { readonly quoteTarget?: HistoryAnchor } =
    quoteTarget ? { ...fields, quoteTarget } : fields;
  const resolve = (url: string) =>
    contextualMediaUrl(url, metadata.threadId, metadata.seq);
  switch (contentType) {
    case 'CONTACT_CARD':
      return {
        ...metadata,
        contentType,
        content: parseContactCard(content),
      } as const;
    case 'LINK': {
      const card = parseLinkCard(content);
      if (card.image) card.image = resolve(card.image);
      if (card.favicon) card.favicon = resolve(card.favicon);
      return {
        ...metadata,
        contentType,
        content: card,
      } as const;
    }
    case 'FORWARD':
      return {
        ...metadata,
        contentType,
        content: parseForwardCard(content),
      } as const;
    case 'PURE_TEXT':
      return {
        ...metadata,
        contentType,
        content: parseTextMessageContent(content),
      } as const;
    case 'SYSTEM':
      return {
        ...metadata,
        contentType,
        content: parseSystemMessageContent(content),
      } as const;
    case 'FILE':
      return {
        ...metadata,
        contentType,
        content: parseMedia[contentType](content, resolve),
      } as const;
    case 'IMAGE':
      return {
        ...metadata,
        contentType,
        content: parseMedia[contentType](content, resolve),
      } as const;
    case 'AUDIO':
      return {
        ...metadata,
        contentType,
        content: parseMedia[contentType](content, resolve),
      } as const;
    case 'VIDEO':
      return {
        ...metadata,
        contentType,
        content: parseMedia[contentType](content, resolve),
      } as const;
    case 'GALLERY':
      return {
        ...metadata,
        contentType,
        content: parseMedia[contentType](content, resolve),
      } as const;
    default:
      return contentType satisfies never;
  }
}

export type SourceMessage = ReturnType<typeof parseSourceMessage>;
