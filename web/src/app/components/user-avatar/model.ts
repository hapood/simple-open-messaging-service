export enum UserAvatarType {
  SELF,
  OTHER,
  GROUP,
}

/** Canonical identity coordinate in the local namespace pair space. Publisher 0
 * is the home namespace, so a home reference `N` is the pair `[0, N]`; use
 * `homeIdentity`. This is the only identity input to avatar rendering: it
 * drives fallback colors and binding-based federated-domain display. It is
 * structural, not conventional, that no domain string can reach the color key. */
export interface AvatarIdentity {
  publisherNamespaceId: number;
  profileNamespaceId: number;
}

/** Canonical form of a home-namespace identity reference. */
export function homeIdentity(namespaceId: number): AvatarIdentity {
  return { publisherNamespaceId: 0, profileNamespaceId: namespaceId };
}
