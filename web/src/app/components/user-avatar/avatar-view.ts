import { UserAvatarType } from './model';

/** Rendered presentation only. No profile coordinates or authorization evidence. */
export interface AvatarView {
  name: string;
  imageUrl: string | null;
  type: UserAvatarType;
  colorKey?: string;
  federatedDomain?: string | null;
  loading?: boolean;
}

// Material 700 family (deep orange 900) — every entry is ≥4.5:1 against the white
// initial (`.ua text { fill: #ffffff }`), so the same palette serves all tile sizes.
// Kept at 12 hues with the two near-identical 600 blues merged into one and a warm
// deep-orange slot added; `src-tauri` LetterAvatar mirrors this verbatim.
const PALETTE = [
  '#D32F2F',
  '#C2185B',
  '#7B1FA2',
  '#4527A0',
  '#303F9F',
  '#1565C0',
  '#00838F',
  '#00796B',
  '#2E7D32',
  '#BF360C',
  '#5D4037',
  '#455A64',
];
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function avatarInitial(name: string): string {
  const words = name.trim().split(/\s+/u);
  const graphemes = (word: string, count: number) =>
    Array.from(segmenter.segment(word), ({ segment }) => segment)
      .slice(0, count)
      .join('');
  if (!name.trim()) return '?';
  return (
    words.length > 1
      ? words
          .slice(0, 2)
          .map((word) => graphemes(word, 1))
          .join('')
      : graphemes(words[0], 2)
  ).toLocaleUpperCase();
}

function colorHash(key = ''): number {
  let hash = 0;
  for (let i = 0; i < key.length; i++)
    hash = (Math.imul(hash, 31) + key.charCodeAt(i)) | 0;
  // Avalanche finish (murmur3 fmix32): the djb2 rolling step leaves biased low bits,
  // and `% PALETTE.length` reads mostly those bits, so structured keys (shared JSON
  // prefixes, short account suffixes) would skew the palette distribution.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

export function avatarBackground(view: AvatarView): string {
  return view.type === UserAvatarType.SELF
    ? 'var(--app-avatar-self-bg)'
    : PALETTE[colorHash(view.colorKey) % PALETTE.length];
}

export function avatarGroupFill(view: AvatarView) {
  if (!view.colorKey)
    return {
      id: 'grp-draft',
      from: 'var(--app-action-primary)',
      to: 'var(--app-action-primary)',
    };
  const hash = colorHash(view.colorKey);
  // Adjacent palette hues, not distant ones: interpolating across far-apart hues
  // (the old hash+5 pairing) walks through desaturated sRGB mud at the midpoint,
  // while neighboring hues stay saturated along the whole gradient. A hash bit
  // picks the neighbor direction so both renderings of the palette occur.
  const offset = hash >>> 4 & 1 ? 1 : PALETTE.length - 1;
  return {
    id: `grp-${hash}`,
    from: PALETTE[hash % PALETTE.length],
    to: PALETTE[(hash + offset) % PALETTE.length],
  };
}
