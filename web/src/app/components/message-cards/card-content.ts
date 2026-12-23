import type { LinkCardContent } from '../../services/link-card-generation.service';

export interface ContactCard {
  account: string;
  domain: string;
  publicKey: string;
  displayName: string;
  bio: string;
  avatar?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fields(content: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(content);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function parseLinkCard(content: string): LinkCardContent {
  const value = fields(content);
  // Bare URLs predate stored metadata. Never activate a malformed JSON object.
  const url = value
    ? (text(value['url']) ?? '')
    : /^[a-z][\w+.-]*:/i.test(content)
      ? content
      : '';
  return {
    url,
    title: text(value?.['title']) || url,
    description: text(value?.['description']) ?? '',
    siteName: text(value?.['siteName']),
    image: text(value?.['image']),
    favicon: text(value?.['favicon']),
  };
}

function isNonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function parseContactCard(content: string): ContactCard | null {
  const value = fields(content);
  if (!value) return null;
  const account = value['account'];
  const domain = value['domain'];
  const publicKey = value['publicKey'];
  const displayName = text(value['displayName']);
  const bio = text(value['bio']);
  if (
    !isNonBlank(account) ||
    !isNonBlank(domain) ||
    !isNonBlank(publicKey) ||
    displayName === undefined ||
    bio === undefined
  )
    return null;
  return {
    account,
    domain,
    publicKey,
    displayName,
    bio,
    avatar: text(value['avatar']),
  };
}
