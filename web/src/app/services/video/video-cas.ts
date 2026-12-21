const VIDEO_CAS_PATH =
  /^\/uploads\/msg-assets\/([0-9a-f]{2})\/([0-9a-f]{2})\/([0-9a-f]{64})(?:\?threadId=[1-9][0-9]*&seq=[1-9][0-9]*)?$/;

/** The server-side content digest is the only identity accepted for a native video or thumbnail. */
export function videoCasDigest(path: string | null | undefined): string | null {
  const match = path?.match(VIDEO_CAS_PATH);
  if (!match || !match[3].startsWith(match[1] + match[2])) return null;
  return match[3];
}
