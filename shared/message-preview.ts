import { parseCallEndedContent } from './call-ended-content.js';
import { parseTextMessageContent } from './text-message-content.js';

const MESSAGE_PREVIEW_MAX_LENGTH = 200;

type DisplayText = (text: string) => string;

/** Semantic presentation data; literal text never doubles as a media marker. */
export type MessagePreviewKind =
  | 'text'
  | 'photo'
  | 'video'
  | 'file'
  | 'voice'
  | 'file-set'
  | 'contact'
  | 'history'
  | 'system'
  | 'call'
  | 'call-missed'
  | 'call-failed'
  | 'call-unreachable'
  | 'call-declined'
  | 'call-cancelled';

export interface MessagePreviewPresentation {
  kind: MessagePreviewKind;
  text?: string;
  count?: number;
}

export function deriveMessagePreviewPresentation(
  contentType: string,
  content: string,
  toDisplayText: DisplayText = (text) => text,
): MessagePreviewPresentation {
  const plain = () => ({
    kind: 'text' as const,
    text: deriveMessagePreview(contentType, content, toDisplayText),
  });
  let value: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      value = parsed as Record<string, unknown>;
  } catch {
    // Malformed optional metadata still has a meaningful type placeholder.
  }
  switch (contentType) {
    case 'IMAGE':
      return { kind: 'photo' };
    case 'VIDEO':
      return { kind: 'video' };
    case 'FILE':
      return { kind: 'file' };
    case 'AUDIO':
      return { kind: 'voice' };
    case 'GALLERY':
      return {
        kind: 'file-set',
        ...(Array.isArray(value['items']) && value['items'].length > 0
          ? { count: value['items'].length }
          : {}),
      };
    case 'CONTACT_CARD':
      return {
        kind: 'contact',
        ...(typeof value['displayName'] === 'string' && value['displayName'].trim()
          ? {
              text: value['displayName']
                .trim()
                .slice(0, MESSAGE_PREVIEW_MAX_LENGTH),
            }
          : {}),
      };
    case 'FORWARD': {
      const first = Array.isArray(value['summaryLines'])
        ? value['summaryLines'].find(
            (line): line is string => typeof line === 'string',
          )
        : undefined;
      const text = first
        ?.replace(/\s+/g, ' ')
        .trim()
        .slice(0, MESSAGE_PREVIEW_MAX_LENGTH);
      return { kind: 'history', ...(text ? { text } : {}) };
    }
    case 'SYSTEM': {
      if (!parseCallEndedContent(content)) return { kind: 'system' };
      switch (value['outcome']) {
        case 'missed':
          return { kind: 'call-missed' };
        case 'failed':
          return { kind: 'call-failed' };
        case 'unreachable':
          return { kind: 'call-unreachable' };
        case 'declined':
          return { kind: 'call-declined' };
        case 'cancelled':
          return { kind: 'call-cancelled' };
        default:
          return { kind: 'call' };
      }
    }
    default:
      return plain();
  }
}

/**
 * Derive the stable, unlocalized conversation-list preview for persisted message content.
 * This module is consumed directly by both the API and Web client so newly introduced content
 * types cannot drift between server-hydrated and local-first previews.
 */
export function deriveMessagePreview(
  contentType: string,
  content: string,
  toDisplayText: DisplayText = (text) => text,
): string {
  switch (contentType) {
    case 'PURE_TEXT':
      return toDisplayText(parseTextMessageContent(content)?.text ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MESSAGE_PREVIEW_MAX_LENGTH);
    case 'LINK':
      return linkPreview(content);
    case 'CONTACT_CARD':
      return contactCardPreview(content);
    case 'IMAGE':
      return '[Photo]';
    case 'SYSTEM':
      return parseCallEndedContent(content)
        ? callPreview(content)
        : '[System message]';
    case 'VIDEO':
      return '[Video]';
    case 'FILE':
      return '[File]';
    case 'AUDIO':
      return '[Voice message]';
    case 'GALLERY':
      return fileSetPreview(content);
    case 'FORWARD':
      return forwardPreview(content);
    default:
      return content.slice(0, MESSAGE_PREVIEW_MAX_LENGTH);
  }
}

function contactCardPreview(content: string): string {
  try {
    const value = JSON.parse(content) as { displayName?: unknown };
    const name =
      typeof value['displayName'] === 'string' ? value['displayName'].trim() : '';
    return name ? `[Contact] ${name}` : '[Contact]';
  } catch {
    return '[Contact]';
  }
}

function linkPreview(content: string): string {
  try {
    const value = JSON.parse(content) as {
      title?: unknown;
      description?: unknown;
      url?: unknown;
    };
    const preview =
      (typeof value.title === 'string' && value.title.trim()
        ? value.title
        : undefined) ??
      (typeof value.description === 'string' && value.description.trim()
        ? value.description
        : undefined) ??
      (typeof value.url === 'string' ? value.url : content);
    return preview
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MESSAGE_PREVIEW_MAX_LENGTH);
  } catch {
    return content.slice(0, MESSAGE_PREVIEW_MAX_LENGTH);
  }
}

function fileSetPreview(content: string): string {
  try {
    const value = JSON.parse(content) as {
      items?: Array<{ kind?: unknown }>;
    };
    if (!value['items']?.length) return '[File set]';
    return `[File set · ${value['items'].length}]`;
  } catch {
    return '[File set]';
  }
}

function forwardPreview(content: string): string {
  try {
    const value = JSON.parse(content) as { summaryLines?: unknown };
    const first = Array.isArray(value['summaryLines'])
      ? value['summaryLines'].find(
          (line): line is string => typeof line === 'string',
        )
      : undefined;
    const summary = first?.replace(/\s+/g, ' ').trim();
    return summary
      ? `[Chat history] ${summary}`.slice(0, MESSAGE_PREVIEW_MAX_LENGTH)
      : '[Chat history]';
  } catch {
    return '[Chat history]';
  }
}

function callPreview(content: string): string {
  try {
    switch ((JSON.parse(content) as { outcome?: unknown }).outcome) {
      case 'missed':
        return '[Missed call]';
      case 'failed':
        return '[Call failed]';
      case 'unreachable':
        return '[Call unreachable]';
      case 'declined':
        return '[Call declined]';
      case 'cancelled':
        return '[Call cancelled]';
      default:
        return '[Call]';
    }
  } catch {
    return '[Call]';
  }
}
