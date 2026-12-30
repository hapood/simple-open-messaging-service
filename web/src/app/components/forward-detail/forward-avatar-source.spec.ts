import { forwardAvatarSource } from './forward-avatar-source';
import type {
  ForwardManifestMessage,
  ForwardWireBundle,
} from './forward-bundle.model';

describe('forwardAvatarSource', () => {
  const digest = 'a'.repeat(64);
  const message: ForwardManifestMessage = {
    id: 1,
    profile: { displayName: 'Alice', avatarDigest: digest },
    contentType: 'PURE_TEXT',
    content: '{"text":"hello"}',
    sentAt: 1,
  };
  const bundle: ForwardWireBundle = {
    id: 'bundle',
    messages: [message],
    children: [],
    assets: [{ digest, bytes: 3268 }],
    accessContext: { threadId: 42, seq: 7 },
  };

  it('resolves an avatar by digest from the wire asset descriptors', () => {
    const source = forwardAvatarSource(message.profile, bundle);
    expect(source.kind).toBe('forward');
    expect(source.name).toBe('Alice');
    expect(source.imageUrl).toBe(
      `/uploads/msg-assets/aa/aa/${digest}?threadId=42&seq=7`,
    );
  });

  it('falls back when the snapshot has no matching asset', () => {
    expect(
      forwardAvatarSource(message.profile, { ...bundle, assets: [] }).imageUrl,
    ).toBeNull();
  });

  it('falls back when there is no bundle context', () => {
    expect(forwardAvatarSource(message.profile, null).imageUrl).toBeNull();
  });
});
