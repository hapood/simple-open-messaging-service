import type { Message } from '../../services/model';
import { toDisplayText } from '../../lib/message-entity';
import { requireTextMessageContent } from '../../../../../shared/text-message-content';
import { formatDuration } from '../message-cards/file-meta.util';
import { parseForwardCard } from '../message-cards/forward-row/forward-card';

export interface MessageCopyLabels {
  photo: string;
  video: string;
  voice: string;
  file: string;
  call: string;
  forward: string;
}

/** Descriptive media fallbacks belong to transcripts, not single-message copy menus. */
export function canCopyMessage(message: Message): boolean {
  return !message.isDeleted && ![
    'IMAGE', 'VIDEO', 'AUDIO', 'FILE', 'GALLERY',
  ].includes(message.contentType);
}

/** Pure raw-content conversion. Never copy wire JSON, storage URLs or rendered HTML. */
export function messageCopyBody(message: Message, labels: MessageCopyLabels): string {
  if (message.isDeleted) return '';
  switch (message.contentType) {
    case 'PURE_TEXT':
      return toDisplayText(requireTextMessageContent(message.content).text).trim();
    case 'LINK': {
      const content = contentObject(message.content);
      return [text(content['title']), text(content['description']), text(content['url'])]
        .filter((value, index, values) => value && values.indexOf(value) === index)
        .join('\n');
    }
    case 'CONTACT_CARD': {
      const content = contentObject(message.content);
      const account = text(content['account']);
      const domain = text(content['domain']);
      return account && domain ? `${account}@${domain}` : '';
    }
    case 'FILE':
      return joinLabel(labels.file, text(contentObject(message.content)['name']));
    case 'IMAGE':
      return joinLabel(labels.photo, text(contentObject(message.content)['name']));
    case 'VIDEO':
      return joinLabel(labels.video, text(contentObject(message.content)['name']));
    case 'AUDIO': {
      const duration = contentObject(message.content)['duration'];
      return joinLabel(labels.voice,
        typeof duration === 'number' && Number.isFinite(duration) && duration >= 0
          ? formatDuration(duration) : '');
    }
    case 'GALLERY': {
      const items = contentObject(message.content)['items'];
      return Array.isArray(items) ? `${labels.photo} × ${items.length}` : labels.photo;
    }
    case 'SYSTEM':
      return '[System message]';
    case 'FORWARD': {
      const card = parseForwardCard(message.content);
      return joinLabel(labels.forward, card ? String(card.messageCount) : '');
    }
    default:
      return '';
  }
}

/** Caller owns querying, tomb filtering and name resolution. No display-message cache. */
export function selectedMessagesCopyText(
  messages: readonly Message[],
  labels: MessageCopyLabels,
  senderName: (message: Message) => string,
): string {
  const threadId = messages[0]?.threadId;
  if (messages.some((message) => message.threadId !== threadId))
    throw new Error('Copy selection must belong to one thread');
  return messages
    .filter((message) => !message.isDeleted)
    .sort((a, b) => a.seq - b.seq)
    .map((message) =>
      `[${formatCopyTimestamp(message.createdAt)}] ${senderName(message)}\n${messageCopyBody(message, labels)}`,
    )
    .join('\n\n');
}

function contentObject(content: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(content);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function joinLabel(label: string, detail: string): string {
  return detail ? `${label} ${detail}` : label;
}

function formatCopyTimestamp(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
