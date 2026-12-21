/** Normalize a backend origin for display and path concatenation. Rust validates
 * native configuration; this utility does not admit or select an endpoint. */
export function canonicalOrigin(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

/** Empty and non-HTTPS origins do not have the HTTPS security posture. */
export function originIsInsecure(origin: string): boolean {
  return !origin || !/^https:\/\//i.test(origin);
}
