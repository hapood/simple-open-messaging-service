import { ChatBoxScroller } from './chat-box-scroller';
import { ScrollerResource } from './scroller-resource';

describe('DOM scroller resource ownership', () => {
  it('coalesces pre-init viewport changes and delivers after idle permission', () => {
    const owner = new ScrollerResource<unknown>();
    owner.viewportChanged();
    owner.viewportChanged();
    expect(owner.context.phase).toBe('pending');
    const calls: string[] = [];
    const kernel = {
      viewportChanged: () => calls.push('viewport'),
      destroy: vi.fn(),
    } as unknown as ChatBoxScroller<unknown>;
    owner.install(kernel);
    expect(calls).toEqual(['viewport']);
    expect(owner.context.kernel).toBe(kernel);
    const resource = owner.context;
    if (resource.phase !== 'initialized') throw new Error('Expected initialized');
    expect(owner.context.kernel).toBe(kernel);
    owner.destroy();
    owner.destroy();
    expect(kernel.destroy).toHaveBeenCalledOnce();
    expect(owner.context.kernel).toBeUndefined();
  });

  it('destroy before DOM initialization rejects installation and stale changes', () => {
    const owner = new ScrollerResource<unknown>();
    owner.viewportChanged();
    owner.destroy();
    owner.viewportChanged();
    const kernel = { viewportChanged: vi.fn() } as unknown as ChatBoxScroller<unknown>;
    expect(() => owner.install(kernel)).toThrow('destroyed');
    expect(kernel.viewportChanged).not.toHaveBeenCalled();
    expect(owner.context.phase).toBe('destroyed');
  });
});
