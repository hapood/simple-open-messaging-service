import {
  deriveMessagePreviewPresentation,
  type MessagePreviewPresentation,
} from './message-preview.js';

export const COMPOSER_ALL_MENTION_ID = 'somfp:audience:all';

export const COMPOSER_POLICY = {
  emptyDraftHoldMs: 320,
  nonEmptyDraftHoldMs: 500,
  minVoiceRecordMs: 500,
  maxVoiceRecordSecs: 60,
  linkDebounceMs: 500,
} as const;

export type ComposerSegment =
  | { readonly kind: 'text'; readonly text: string }
  | {
      readonly kind: 'mention';
      readonly id: string;
      readonly label: string;
    };

export function voiceHoldThresholdMs(hasDraft: boolean): number {
  return hasDraft
    ? COMPOSER_POLICY.nonEmptyDraftHoldMs
    : COMPOSER_POLICY.emptyDraftHoldMs;
}

export function isComposerVoiceTooShort(durationMs: number): boolean {
  return durationMs < COMPOSER_POLICY.minVoiceRecordMs;
}

/** Merge adjacent text runs and drop empty text nodes so segment lists stay canonical. */
export function normalizeComposerSegments(
  segments: readonly ComposerSegment[],
): ComposerSegment[] {
  const out: ComposerSegment[] = [];
  for (const segment of segments) {
    if (segment.kind === 'text') {
      if (!segment.text) continue;
      const last = out.at(-1);
      if (last?.kind === 'text') {
        out[out.length - 1] = { kind: 'text', text: last.text + segment.text };
      } else {
        out.push({ kind: 'text', text: segment.text });
      }
    } else if (segment.id && segment.label) {
      out.push({ kind: 'mention', id: segment.id, label: segment.label });
    } else if (segment.label) {
      const fallback = `@${segment.label}`;
      const last = out.at(-1);
      if (last?.kind === 'text') {
        out[out.length - 1] = { kind: 'text', text: last.text + fallback };
      } else {
        out.push({ kind: 'text', text: fallback });
      }
    }
  }
  return out;
}

export function hasNonWhitespaceSegments(
  segments: readonly ComposerSegment[],
): boolean {
  for (const segment of segments) {
    if (segment.kind === 'mention' && segment.id && segment.label) return true;
    if (segment.kind === 'text' && segment.text.trim().length > 0) return true;
  }
  return false;
}

/** Trim leading and trailing ASCII/Unicode whitespace around text segments while preserving mention atoms. */
export function trimComposerSegments(
  segments: readonly ComposerSegment[],
): ComposerSegment[] {
  const normalized = normalizeComposerSegments(segments);
  if (normalized.length === 0) return [];
  let start = 0;
  while (start < normalized.length) {
    const first = normalized[start]!;
    if (first.kind !== 'text') break;
    const trimmed = first.text.trimStart();
    if (trimmed) {
      normalized[start] = { kind: 'text', text: trimmed };
      break;
    }
    start++;
  }
  if (start >= normalized.length) return [];
  let end = normalized.length - 1;
  while (end >= start) {
    const last = normalized[end]!;
    if (last.kind !== 'text') break;
    const trimmed = last.text.trimEnd();
    if (trimmed) {
      normalized[end] = { kind: 'text', text: trimmed };
      break;
    }
    end--;
  }
  return normalized.slice(start, end + 1);
}

/** Serialize structured editor segments into canonical SOMFP PURE_TEXT body string. */
export function serializeComposerSegments(
  segments: readonly ComposerSegment[],
): string {
  let out = '';
  for (const segment of normalizeComposerSegments(segments)) {
    if (segment.kind === 'text') {
      out += escapeComposerPlainText(segment.text);
      continue;
    }
    if (segment.id === COMPOSER_ALL_MENTION_ID) {
      out += serializeAudienceEntity(segment.label);
    } else {
      const token = trySerializeUserChipEntity(segment.label, segment.id);
      out += token ?? escapeComposerPlainText(`@${segment.label}`);
    }
  }
  return out;
}

/** Parse canonical SOMFP PURE_TEXT body string into structured presenter segments. */
export function parseComposerSegments(canonical: string): ComposerSegment[] {
  const segments: ComposerSegment[] = [];
  let text = '';
  const flushText = () => {
    if (!text) return;
    const last = segments.at(-1);
    if (last?.kind === 'text') {
      segments[segments.length - 1] = {
        kind: 'text',
        text: last.text + text,
      };
    } else {
      segments.push({ kind: 'text', text });
    }
    text = '';
  };

  for (let i = 0; i < canonical.length; ) {
    if (canonical[i] === '\\' && canonical[i + 1] === '\\') {
      text += '\\';
      i += 2;
      continue;
    }
    if (canonical[i] === '\\' && canonical[i + 1] === '[') {
      text += '[';
      i += 2;
      continue;
    }
    if (canonical[i] === '[') {
      const parsed = parseEntityAt(canonical, i);
      if (parsed) {
        flushText();
        segments.push(parsed.segment);
        i = parsed.end;
        continue;
      }
    }
    text += canonical[i];
    i++;
  }
  flushText();
  return segments;
}

/** Render canonical SOMFP text into display text without exposing SOMFP URIs. */
export function composerCanonicalToDisplayText(canonical: string): string {
  return parseComposerSegments(canonical)
    .map((segment) =>
      segment.kind === 'text' ? segment.text : `@${segment.label}`,
    )
    .join('');
}

/** Derive isomorphic quote/conversation text-only preview presentation with entity display conversion. */
export function deriveComposerQuotePreview(
  contentType: string,
  content: string,
): MessagePreviewPresentation {
  return deriveMessagePreviewPresentation(
    contentType,
    content,
    composerCanonicalToDisplayText,
  );
}

export function escapeComposerPlainText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; ) {
    if (text[i] === '\\') {
      out += '\\\\';
      i++;
      continue;
    }
    if (text[i] === '[' && parseEntityAt(text, i)) {
      out += '\\[';
      i++;
      continue;
    }
    out += text[i];
    i++;
  }
  return out;
}

function serializeAudienceEntity(label: string): string {
  return `[@${escapeLabel(label)}](somfp://audience/all)`;
}

function trySerializeUserChipEntity(
  label: string,
  chipId: string,
): string | null {
  if (!label) return null;
  const slash = chipId.indexOf('/');
  if (slash <= 0 || slash !== chipId.lastIndexOf('/')) return null;
  const nsPart = chipId.slice(0, slash);
  const account = chipId.slice(slash + 1);
  const namespaceId = Number(nsPart);
  if (
    !Number.isSafeInteger(namespaceId) ||
    namespaceId < 0 ||
    String(namespaceId) !== nsPart ||
    !account
  ) {
    return null;
  }
  return `[@${escapeLabel(label)}](somfp://user/${namespaceId}/${encodeURIComponent(account)})`;
}

function parseEntityAt(
  content: string,
  start: number,
): { segment: Extract<ComposerSegment, { kind: 'mention' }>; end: number } | null {
  if (content[start] !== '[' || content[start + 1] !== '@') return null;
  const labelResult = readLabel(content, start + 2);
  if (!labelResult || !labelResult.label) return null;
  if (content[labelResult.end + 1] !== '(') return null;
  const uriStart = labelResult.end + 2;
  const closeParen = content.indexOf(')', uriStart);
  if (closeParen < 0) return null;

  const uriText = content.slice(uriStart, closeParen);
  const audienceUri = 'somfp://audience/all';
  if (uriText === audienceUri) {
    return {
      segment: {
        kind: 'mention',
        id: COMPOSER_ALL_MENTION_ID,
        label: labelResult.label,
      },
      end: closeParen + 1,
    };
  }

  const userPrefix = 'somfp://user/';
  if (!uriText.startsWith(userPrefix)) return null;
  const rest = uriText.slice(userPrefix.length);
  if (rest.includes('?') || rest.includes('#')) return null;
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash !== rest.lastIndexOf('/')) return null;
  const nsPart = rest.slice(0, slash);
  const encodedAccount = rest.slice(slash + 1);
  if (!encodedAccount) return null;
  const namespaceId = Number(nsPart);
  if (
    !Number.isSafeInteger(namespaceId) ||
    namespaceId < 0 ||
    String(namespaceId) !== nsPart
  ) {
    return null;
  }
  let account: string;
  try {
    account = decodeURIComponent(encodedAccount);
  } catch {
    return null;
  }
  if (!account || account.includes('/') || encodeURIComponent(account) !== encodedAccount) {
    return null;
  }
  return {
    segment: {
      kind: 'mention',
      id: `${namespaceId}/${account}`,
      label: labelResult.label,
    },
    end: closeParen + 1,
  };
}

function readLabel(
  content: string,
  start: number,
): { label: string; end: number } | null {
  let label = '';
  for (let i = start; i < content.length; i++) {
    if (content[i] === '\\') {
      const escaped = content[i + 1];
      if (escaped === '\\' || escaped === '[' || escaped === ']') {
        label += escaped;
        i++;
        continue;
      }
      label += '\\';
      continue;
    }
    if (content[i] === ']') return { label, end: i };
    label += content[i];
  }
  return null;
}

function escapeLabel(label: string): string {
  return label.replace(/[\\[\]]/g, '\\$&');
}
