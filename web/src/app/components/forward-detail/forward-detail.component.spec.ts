import { signal } from '@angular/core';
import { ScrollerResource } from '../../lib/chat-box/scroller-resource';
import type { ChatBoxScroller } from '../../lib/chat-box/chat-box-scroller';
import type { ChatItemData } from '../message-cards/chat-item';
import { ForwardDetailComponent } from './forward-detail.component';
import type {
  ForwardManifestMessage,
  ForwardWireBundle,
} from './forward-bundle.model';

describe('forward snapshot window ownership', () => {
  function setup() {
    const component = Object.create(
      ForwardDetailComponent.prototype,
    ) as ForwardDetailComponent;
    const pending: Array<{ resolve(): void; reject(error: Error): void }> = [];
    let boundSource: { destroy(): void } | undefined;
    const kernel = {
      unbind: vi.fn(() => {
        boundSource?.destroy();
        boundSource = undefined;
      }),
      destroy: vi.fn(),
      bind: vi.fn((source: { destroy(): void }) => {
        boundSource = source;
      }),
      getMountedGeometry: vi.fn(() => ({})),
      openWindow: vi.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            pending.push({ resolve, reject });
          }),
      ),
    };
    const scrollerResource = new ScrollerResource<ChatItemData>();
    scrollerResource.install({ ...kernel, setActive: vi.fn() } as unknown as ChatBoxScroller<ChatItemData>, true);
    Object.assign(component, { scrollerResource, snapshotItems: [] });
    return { component, kernel, pending };
  }

  it.each(['resolve', 'reject'] as const)(
    'replacing a window cancels its caller before late %s',
    async (outcome) => {
      const { component, kernel, pending } = setup();
      const first = component['openSnapshotWindow']({
        kind: 'message',
        anchor: 'center',
        messageId: 1,
      });
      const source = component['snapshotSource']!;
      const destroy = vi.spyOn(source, 'destroy');
      const next = component['openSnapshotWindow']({
        kind: 'message',
        anchor: 'center',
        messageId: 2,
      });
      expect(await first).toBe(false);
      expect(destroy).toHaveBeenCalledOnce();
      expect(component['snapshotSource']).not.toBe(source);
      expect(kernel.destroy).not.toHaveBeenCalled();
      if (outcome === 'resolve') pending[0].resolve();
      else pending[0].reject(new Error('old snapshot failure'));
      await Promise.resolve();
      expect(kernel.getMountedGeometry).not.toHaveBeenCalled();
      pending[1].resolve();
      expect(await next).toBe(true);
      expect(kernel.getMountedGeometry).toHaveBeenCalledExactlyOnceWith(2);
      component.ngOnDestroy();
    },
  );

  it('destroy settles pending navigation and releases window resources once', async () => {
    const { component, kernel, pending } = setup();
    const navigation = component['openSnapshotWindow']({
      kind: 'message',
      anchor: 'center',
      messageId: 1,
    });
    const source = component['snapshotSource']!;
    const destroy = vi.spyOn(source, 'destroy');
    component.ngOnDestroy();
    expect(await navigation).toBe(false);
    expect(destroy).toHaveBeenCalledOnce();
    expect(kernel.destroy).toHaveBeenCalledOnce();
    expect(component['snapshotInitialization']).toBeUndefined();
    expect(component['snapshotSource']).toBeUndefined();
    pending[0].resolve();
    await Promise.resolve();
    expect(kernel.getMountedGeometry).not.toHaveBeenCalled();
    component.ngOnDestroy();
    expect(destroy).toHaveBeenCalledOnce();
    expect(kernel.destroy).toHaveBeenCalledOnce();
  });
});

describe('forward attachment projection', () => {
  it.each(['IMAGE', 'VIDEO', 'AUDIO', 'FILE', 'GALLERY'])(
    'binds %s to the carrier while retaining snapshot attribution',
    (contentType) => {
      const digest = 'a'.repeat(64);
      const item = {
        url: `/uploads/msg-assets/aa/aa/${digest}`,
        name: 'attachment',
        size: 100,
        mimeType: 'application/octet-stream',
        w: 640,
        h: 480,
        duration: 12,
      };
      const message: ForwardManifestMessage = {
        id: 1,
        profile: { displayName: 'Alice' },
        contentType,
        content: JSON.stringify(
          contentType === 'GALLERY'
            ? { items: [{ ...item, kind: 'IMAGE' }] }
            : item,
        ),
        sentAt: 1700000000000,
      };
      const closure: ForwardWireBundle = {
        id: 'root',
        messages: [message],
        children: [],
        assets: [{ digest, bytes: 100 }],
        accessContext: { threadId: 42, seq: 7 },
      };
      const component = Object.create(
        ForwardDetailComponent.prototype,
      ) as ForwardDetailComponent;
      Object.assign(component, { closure: signal(closure) });
      const data = component['toMsgData'](message, 999, closure);
      const expectedUrl = `${item.url}?threadId=42&seq=7`;
      if (contentType === 'FILE') {
        expect(data.file).toEqual({
          url: expectedUrl,
          name: item.name,
          size: item.size,
          mimeType: item.mimeType,
        });
      } else {
        expect(data.images).toHaveLength(1);
        expect(data.images![0]).toMatchObject({
          src: expectedUrl,
          msgId: 999,
          senderName: 'Alice',
          sentAt: message.sentAt,
        });
      }
    },
  );
});

// Exercise the display projection without mounting the modal or its injected services.
describe('forward reply display', () => {
  const original: ForwardManifestMessage = {
    id: 1,
    profile: { displayName: 'alice' },
    contentType: 'PURE_TEXT',
    content: '{"text":"original"}',
    sentAt: 1,
  };
  const reply = (seq?: number): ForwardManifestMessage => ({
    ...original,
    id: 2,
    content: '{"text":"reply"}',
    ...(seq === undefined ? {} : { quoteTargetId: seq }),
  });
  function project(message: ForwardManifestMessage) {
    const component = Object.create(
      ForwardDetailComponent.prototype,
    ) as ForwardDetailComponent;
    Object.assign(component, { closure: signal(null) });
    return component['toMsgData'](message, 2, {
      id: 'bundle',
      messages: [original, message],
    });
  }
  it('renders equal display names as independent snapshots', () => {
    const first = project(original);
    const second = project(reply());
    expect(first.type).toBe('msg');
    expect(second.type).toBe('msg');
    if (first.type !== 'msg' || second.type !== 'msg') {
      throw new Error('expected ordinary snapshot rows');
    }
    expect(first.name).toBe('alice');
    expect(second.name).toBe('alice');
    expect(first.senderDisplayContext).toBe('forward');
    expect(second.senderDisplayContext).toBe('forward');
    expect(first.isGroupConversation).toBeUndefined();
    expect(second.isGroupConversation).toBeUndefined();
    expect(first.creator).toBe(JSON.stringify(['bundle', 1]));
    expect(second.creator).toBe(JSON.stringify(['bundle', 2]));
    expect(first.avatarIdentityId).toBe(first.creator);
    expect(second.avatarIdentityId).toBe(second.creator);
    expect(first.sender?.kind).toBe('forward');
    expect(first.sender).toEqual({
      kind: 'forward',
      name: 'alice',
      imageUrl: null,
    });
  });
  it('preserves an absent quote without enabling navigation', () => {
    expect(project(reply(0)).quote).toEqual({
      kind: 'unavailable',
      seq: 0,
      status: 'NOT_FOUND',
    });
  });
  it('resolves a selected target as a non-interactive snapshot in the enclosing bundle', () => {
    expect(project(reply(1)).quote).toEqual({
      kind: 'snapshot',
      author: 'alice',
      body: 'original',
    });
  });
  it('displays an unresolved positive reference as unavailable', () => {
    expect(project(reply(99)).quote).toEqual({
      kind: 'unavailable',
      seq: 0,
      status: 'NOT_FOUND',
    });
  });
  it('keeps ordinary text distinct from an absent quote', () => {
    expect(project(reply()).quote).toBeUndefined();
  });
});

describe('forward nested card projection', () => {
  it('counts shared nested children for every reference without duplicating bodies', () => {
    const card = (
      id: number,
      childBundleId: string,
    ): ForwardManifestMessage => ({
      id,
      profile: { displayName: 'Alice' },
      contentType: 'FORWARD',
      content: JSON.stringify({ bundleId: childBundleId }),
      sentAt: 1,
      childBundleId,
    });
    const leaf: ForwardManifestMessage = {
      id: 1,
      profile: { displayName: 'Bob' },
      contentType: 'PURE_TEXT',
      content: JSON.stringify({ text: 'hello' }),
      sentAt: 2,
    };
    const message = card(1, 'child');
    const closure: ForwardWireBundle = {
      id: 'root',
      messages: [message],
      children: [
        { id: 'child', messages: [card(1, 'leaf'), card(2, 'leaf')] },
        { id: 'leaf', messages: [leaf] },
      ],
      assets: [],
      accessContext: { threadId: 42, seq: 7 },
    };
    const component = Object.create(
      ForwardDetailComponent.prototype,
    ) as ForwardDetailComponent;
    Object.assign(component, { closure: signal(closure) });
    const data = component['toMsgData'](message, 1, closure);
    expect(JSON.parse(data.text).messageCount).toBe(4);
    expect(JSON.parse(data.text).summaryLines).toHaveLength(2);
    expect(closure.children).toHaveLength(2);
  });

  it('rebuilds a local card from a wire-only nested forward reference', () => {
    const message: ForwardManifestMessage = {
      id: 1,
      profile: { displayName: 'Alice' },
      contentType: 'FORWARD',
      content: JSON.stringify({ bundleId: 'child' }),
      sentAt: 1,
      childBundleId: 'child',
    };
    const childMessage: ForwardManifestMessage = {
      id: 1,
      profile: { displayName: 'Bob' },
      contentType: 'PURE_TEXT',
      content: JSON.stringify({ text: 'hello' }),
      sentAt: 2,
    };
    const closure: ForwardWireBundle = {
      id: 'root',
      messages: [message],
      children: [{ id: 'child', messages: [childMessage] }],
      assets: [],
      accessContext: { threadId: 42, seq: 7 },
    };
    const component = Object.create(
      ForwardDetailComponent.prototype,
    ) as ForwardDetailComponent;
    Object.assign(component, { closure: signal(closure) });

    const data = component['toMsgData'](message, 1, closure);

    expect(JSON.parse(data.text)).toEqual({
      bundleId: 'child',
      summaryLines: ['Bob：hello'],
      messageCount: 1,
    });
  });
});

describe('forward snapshot avatar', () => {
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
  function project(closure: ForwardWireBundle) {
    const component = Object.create(
      ForwardDetailComponent.prototype,
    ) as ForwardDetailComponent;
    Object.assign(component, { closure: signal(closure) });
    const item = component['toMsgData'](message, 1, closure);
    if (item.sender?.kind !== 'forward')
      throw new Error('expected forward source');
    return item.sender.imageUrl;
  }

  it('resolves an avatar by digest from the wire asset descriptors', () => {
    expect(project(bundle)).toBe(
      `/uploads/msg-assets/aa/aa/${digest}?threadId=42&seq=7`,
    );
  });

  it('falls back when the snapshot has no matching asset', () => {
    expect(project({ ...bundle, assets: [] })).toBeNull();
  });
});
