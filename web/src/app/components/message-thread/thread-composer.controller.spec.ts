import { describe, expect, it, vi } from 'vitest';
import { signal } from '@angular/core';
import { MessageThreadComponent } from './friend-message.component';
import { ChatSurfaceLifecycle } from './chat-surface-lifecycle';
import {
  ThreadComposerController,
  type ThreadComposerHandlers,
} from './thread-composer.controller';

function handlers(): ThreadComposerHandlers {
  return {
    text: vi.fn().mockResolvedValue(undefined),
    image: vi.fn(),
    file: vi.fn(),
    nativeFiles: vi.fn(),
    link: vi.fn().mockResolvedValue(undefined),
    contact: vi.fn(),
    paste: vi.fn(),
    audio: vi.fn(),
  };
}

describe('Native composer admission acknowledgment', () => {
  function setup() {
    const component = Object.create(MessageThreadComponent.prototype);
    const lifecycle = new ChatSurfaceLifecycle();
    lifecycle.bind(42);
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const admission = new Promise<void>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    const text = signal('hello');
    Object.assign(component, {
      lifecycle,
      nativeComposerContextId: 7,
      nativeDraftRevision: 0,
      nativeDraft: { text, set: text.set, clearLink: vi.fn() },
      nativeComposer: { acknowledge: vi.fn(), update: vi.fn() },
      saveNativeComposerDraft: vi.fn(),
      composerDrafts: { get: vi.fn(), clearIfCurrent: vi.fn() },
      admitSendIntent: vi.fn(() => admission),
      profileSession: { capture: () => ({}), isCurrent: vi.fn(() => true) },
      toast: { warn: vi.fn() },
      transloco: { translate: (key: string) => key },
    });
    return { component, lifecycle, resolve, reject };
  }

  it('acknowledges only successful admission and blocks duplicate requests', async () => {
    const { component, resolve } = setup();
    const event = {
      kind: 'sendText',
      text: 'hello',
      actionId: 1,
      contextId: 7,
    };
    const pending = component.admitNativeText(event);
    await component.admitNativeText(event);
    expect(component.admitSendIntent).toHaveBeenCalledOnce();
    expect(component.nativeComposer.acknowledge).not.toHaveBeenCalled();
    expect(component.nativeDraft.text()).toBe('hello');
    resolve();
    await pending;
    expect(
      component.nativeComposer.acknowledge,
    ).toHaveBeenCalledExactlyOnceWith(1, true);
    expect(component.nativeDraft.text()).toBe('');
  });

  it('rejects the native action and retains its draft/generation when admission fails', async () => {
    const { component, reject } = setup();
    const pending = component.admitNativeText({
      kind: 'sendText',
      text: 'hello',
      actionId: 1,
      contextId: 7,
    });
    reject(new Error('disk full'));
    await pending;
    expect(
      component.nativeComposer.acknowledge,
    ).toHaveBeenCalledExactlyOnceWith(1, false);
    expect(component.nativeDraft.text()).toBe('hello');
    expect(component.nativeDraft.clearLink).not.toHaveBeenCalled();
    expect(component.toast.warn).toHaveBeenCalledOnce();
  });

  it('releases the native pending action without clearing newer edits', async () => {
    const { component, resolve } = setup();
    const pending = component.admitNativeText({
      kind: 'sendText',
      text: 'hello',
      actionId: 1,
      contextId: 7,
    });
    component.dispatchNativeComposerEvent({ kind: 'draft', text: 'new draft' });
    resolve();
    await pending;
    expect(
      component.nativeComposer.acknowledge,
    ).toHaveBeenCalledExactlyOnceWith(1, false);
    expect(component.nativeDraft.text()).toBe('new draft');
  });

  it.each(['context', 'binding', 'session'] as const)(
    'does not acknowledge into a successor %s',
    async (change) => {
      const { component, lifecycle, resolve } = setup();
      const pending = component.admitNativeText({
        kind: 'sendText',
        text: 'hello',
        actionId: 1,
        contextId: 7,
      });
      if (change === 'context') component.nativeComposerContextId = 8;
      else if (change === 'binding') {
        lifecycle.unbind();
        lifecycle.bind(42);
      } else component.profileSession.isCurrent.mockReturnValue(false);
      resolve();
      await pending;
      expect(component.nativeComposer.acknowledge).not.toHaveBeenCalled();
      expect(component.nativeDraft.clearLink).not.toHaveBeenCalled();
    },
  );

  it('cleans the original native stored snapshot after navigation without touching the successor', async () => {
    const { component, lifecycle, resolve } = setup();
    const snapshot = { threadId: 42, plainText: 'hello' };
    component.composerDrafts.get.mockReturnValue(snapshot);
    const pending = component.admitNativeText({
      kind: 'sendText',
      text: 'hello',
      actionId: 1,
      contextId: 7,
    });
    lifecycle.unbind();
    lifecycle.bind(99);
    component.nativeComposerContextId = 8;
    resolve();
    await pending;
    expect(
      component.composerDrafts.clearIfCurrent,
    ).toHaveBeenCalledExactlyOnceWith(42, snapshot);
    expect(component.nativeComposer.acknowledge).not.toHaveBeenCalled();
    expect(component.nativeDraft.clearLink).not.toHaveBeenCalled();
  });

  it('clears native link text only after admission', async () => {
    const { component, resolve } = setup();
    const pending = component.admitNativeDraft(
      { kind: 'link', generationId: 'generation', content: {} },
      7,
    );
    expect(component.nativeComposer.update).not.toHaveBeenCalled();
    resolve();
    await pending;
    expect(component.nativeComposer.update).toHaveBeenCalledExactlyOnceWith(7, {
      clearDraft: true,
    });
    expect(component.nativeDraft.text()).toBe('');
  });
});

describe('ThreadComposerController', () => {
  it('routes each intent to exactly one matching handler', async () => {
    const host = handlers();
    const controller = new ThreadComposerController(host);
    const intent = { kind: 'text' as const, text: 'hello' };
    await controller.dispatch(intent);
    expect(host.text).toHaveBeenCalledWith(intent);
    expect(host.file).not.toHaveBeenCalled();
  });

  it.each(['text', 'link'] as const)(
    'waits for %s admission and propagates failure',
    async (kind) => {
      const host = handlers();
      let reject!: (error: Error) => void;
      const admission = new Promise<void>((_resolve, fail) => {
        reject = fail;
      });
      host[kind] = vi.fn().mockReturnValue(admission);
      const controller = new ThreadComposerController(host);
      const intent =
        kind === 'text'
          ? { kind, text: 'hello' }
          : { kind, generationId: 'generation', content: {} };
      const settled = vi.fn();
      const result = controller.dispatch(
        intent as Parameters<typeof controller.dispatch>[0],
      );
      void result.then(settled, settled);
      await Promise.resolve();
      expect(settled).not.toHaveBeenCalled();
      const error = new Error('storage unavailable');
      reject(error);
      await expect(result).rejects.toBe(error);
    },
  );

  it('normalizes other intents to a promise and propagates synchronous errors', async () => {
    const host = handlers();
    const controller = new ThreadComposerController(host);
    await expect(
      controller.dispatch({ kind: 'file', files: [] }),
    ).resolves.toBeUndefined();
    host.image = () => {
      throw new Error('picker failed');
    };
    await expect(
      controller.dispatch({ kind: 'image', files: [] }),
    ).rejects.toThrow('picker failed');
  });
});
