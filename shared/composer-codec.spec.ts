import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  COMPOSER_POLICY,
  composerCanonicalToDisplayText,
  deriveComposerQuotePreview,
  parseComposerSegments,
  serializeComposerSegments,
  trimComposerSegments,
  voiceHoldThresholdMs,
  type ComposerSegment,
} from './composer-codec.js';
import type { MessagePreviewPresentation } from './message-preview.js';

interface ComposerFixtureFile {
  policy: typeof COMPOSER_POLICY;
  segmentRoundTrips: Array<{
    name: string;
    segments: ComposerSegment[];
    canonical: string;
    display: string;
  }>;
  malformedCanonicalToText: string[];
  previews: Array<{
    name: string;
    contentType: string;
    content: string;
    expected: MessagePreviewPresentation;
  }>;
  voiceDecisions: Array<{
    hasDraft: boolean;
    holdThresholdMs: number;
  }>;
}

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(
  readFileSync(resolve(here, './fixtures/composer-session.json'), 'utf8'),
) as ComposerFixtureFile;

describe('composer codec shared fixtures (TS)', () => {
  it('matches shared composer policy constants', () => {
    expect(COMPOSER_POLICY).toEqual(fixtures.policy);
    for (const item of fixtures.voiceDecisions) {
      expect(voiceHoldThresholdMs(item.hasDraft)).toBe(item.holdThresholdMs);
    }
  });

  it.each(fixtures.segmentRoundTrips)(
    'round-trips segments <-> canonical: $name',
    ({ segments, canonical, display }) => {
      expect(serializeComposerSegments(segments)).toBe(canonical);
      expect(parseComposerSegments(canonical)).toEqual(segments);
      expect(composerCanonicalToDisplayText(canonical)).toBe(display);
    },
  );

  it.each(fixtures.malformedCanonicalToText)(
    'degrades malformed entity %j to plain text',
    (input) => {
      expect(parseComposerSegments(input)).toEqual([
        { kind: 'text', text: input },
      ]);
    },
  );

  it.each(fixtures.previews)(
    'derives preview presentation: $name',
    ({ contentType, content, expected }) => {
      expect(deriveComposerQuotePreview(contentType, content)).toEqual(expected);
    },
  );

  it('trims surrounding whitespace while keeping boundary mentions intact', () => {
    expect(
      trimComposerSegments([
        { kind: 'text', text: '  \n ' },
        { kind: 'mention', id: '0/alice', label: 'Alice' },
        { kind: 'text', text: '  hi  ' },
      ]),
    ).toEqual([
      { kind: 'mention', id: '0/alice', label: 'Alice' },
      { kind: 'text', text: '  hi' },
    ]);
    expect(trimComposerSegments([{ kind: 'text', text: '   \n\t ' }])).toEqual(
      [],
    );
  });
});
