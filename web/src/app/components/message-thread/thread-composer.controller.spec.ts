import { describe, expect, it, vi } from 'vitest';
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
