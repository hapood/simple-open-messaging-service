import type { AvatarProfileRef } from '../../services/avatar-profile-ref';
import { UserAvatarType, type AvatarIdentity } from './model';

export interface AvatarAppearance {
  type?: UserAvatarType;
  account?: string | null;
  /** Identity coordinate. Absent when the surface has no local namespace yet
   * (an unresolved cold contact card), which degrades the color key to the account. */
  identity?: AvatarIdentity | null;
  /** Federated domain for the display badge only (frozen contact-card address).
   * Display metadata; it never participates in the color key. */
  domainBadge?: string | null;
  loading?: boolean;
}

/** Sources are mutually exclusive: a missing snapshot image never falls through to a profile. */
export type AvatarSource =
  | (AvatarAppearance & {
      kind: 'demand';
      profile: AvatarProfileRef;
      fallbackName: string;
    })
  | (AvatarAppearance & {
      kind: 'snapshot';
      name: string;
      imageUrl: string | null;
    })
  | {
      kind: 'forward';
      name: string;
      /** Already authorized and adapted by the forward domain. No identity or badge inputs. */
      imageUrl: string | null;
    };

/**
 * Color identity is opaque to the paint layer and never derived from a display name.
 * All identities live in one coordinate space: `namespace N` implies home
 * publisher 0, so home and publisher-scoped references of the same person build
 * the same key and paint one color on every surface.
 *
 * A surface without an identity (a cold contact card, resolved only on open)
 * degrades to the account alone. A domain string must never enter the key: the
 * frozen form and the resolved form of one person would otherwise repaint.
 */
export function avatarColorKey(source: AvatarAppearance): string | undefined {
  if (!source.account) return undefined;
  const identity = source.identity;
  const coordinate = identity
    ? [identity.publisherNamespaceId, identity.profileNamespaceId]
    : null;
  return JSON.stringify([
    source.type === UserAvatarType.GROUP ? 'g' : 'u',
    coordinate,
    source.account,
  ]);
}
