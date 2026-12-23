import { toDisplayText } from '../../lib/message-entity';
import { formatDuration } from '../message-cards/file-meta.util';
import type { SourceMessage } from './source-message';

export interface MessageCopyLabels {
  photo: string;
  video: string;
  voice: string;
  file: string;
  call: string;
  system: string;
  forward: string;
}

/** Descriptive media fallbacks belong to transcripts, not single-message copy menus. */
export function canCopyMessage(message: SourceMessage): boolean {
  return (
    !message.isDeleted &&
    !['IMAGE', 'VIDEO', 'AUDIO', 'FILE', 'GALLERY'].includes(
      message.contentType,
    )
  );
}

/** Copy display text, never wire JSON, storage URLs or rendered HTML. */
export function messageCopyBody(
  message: SourceMessage,
  labels: MessageCopyLabels,
): string {
  if (message.isDeleted) return '';
  const { contentType, content } = message;
  switch (contentType) {
    case 'PURE_TEXT':
      return content ? toDisplayText(content.text).trim() : '';
    case 'LINK':
      return [content.title, content.description, content.url]
        .map((value) => value.trim())
        .filter(
          (value, index, values) => value && values.indexOf(value) === index,
        )
        .join('\n');
    case 'CONTACT_CARD':
      return content
        ? `${content.account.trim()}@${content.domain.trim()}`
        : '';
    case 'FILE':
      return joinLabel(labels.file, content?.name);
    case 'IMAGE':
      return joinLabel(labels.photo, content?.name);
    case 'VIDEO':
      return joinLabel(labels.video, content?.name);
    case 'AUDIO':
      return joinLabel(labels.voice, formatDuration(content?.duration ?? 0));
    case 'GALLERY':
      return content
        ? `${labels.photo} × ${content.items.length}`
        : labels.photo;
    case 'SYSTEM':
      return content?.type === 'CALL_ENDED' ? labels.call : labels.system;
    case 'FORWARD':
      return joinLabel(labels.forward, content?.messageCount.toString());
  }
}

/** Caller owns querying, tomb filtering and name resolution. No display-message cache. */
export function selectedMessagesCopyText(
  messages: readonly SourceMessage[],
  labels: MessageCopyLabels,
  senderName: (message: SourceMessage) => string,
): string {
  const threadId = messages[0]?.threadId;
  if (messages.some((message) => message.threadId !== threadId))
    throw new Error('Copy selection must belong to one thread');
  return messages
    .filter((message) => !message.isDeleted)
    .sort((a, b) => a.seq - b.seq)
    .map(
      (message) =>
        `[${formatCopyTimestamp(message.createdAt)}] ${senderName(message)}\n${messageCopyBody(message, labels)}`,
    )
    .join('\n\n');
}

function joinLabel(label: string, detail?: string): string {
  const value = detail?.trim();
  return value ? `${label} ${value}` : label;
}

function formatCopyTimestamp(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
