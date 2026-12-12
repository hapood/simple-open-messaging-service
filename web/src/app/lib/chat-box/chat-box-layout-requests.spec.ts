import { ChatBoxScroller } from './chat-box-scroller';
import type { CbHooks, KernelState } from './chat-box-scroller';

/** Explicit white-box surface for admission tests; rendering is tested separately. */
interface LayoutProbe {
  state: KernelState;
  balance(): void;
  syncDemandRegions(): void;
  scrollingToLatest: boolean;
}

describe('kernel layout requests', () => {
  let kernel: ChatBoxScroller;
  let active: boolean;
  let viewport: HTMLDivElement;
  let painted: ReturnType<typeof vi.fn<() => void>>;
  let balanced: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    vi.useFakeTimers();
    active = false;
    viewport = document.createElement('div');
    painted = vi.fn();
    kernel = new ChatBoxScroller({
      viewport,
      content: document.createElement('div'),
      hooks: {} as CbHooks<unknown>,
      isActive: () => active,
      onViewportPaint: painted,
      config: {},
      onWindowJump: () => Promise.resolve(false),
      onScroll: () => {},
      onFullyVisibleEnter: () => {},
      onItemMounted: () => {},
    });
    const probe = kernel as unknown as LayoutProbe;
    probe.state = 'steady';
    vi.spyOn(probe, 'syncDemandRegions').mockImplementation(() => {});
    balanced = vi.fn();
    vi.spyOn(probe, 'balance').mockImplementation(balanced);
  });

  afterEach(() => {
    kernel.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('defers resize measurement for 200ms and publishes it immediately at consumption', () => {
    active = true;
    kernel.viewportChanged();
    expect(painted).not.toHaveBeenCalled();
    vi.advanceTimersByTime(199);
    expect(painted).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(painted).toHaveBeenCalledOnce();
  });

  it('retains idle resize after the timer and consumes it on activation', () => {
    kernel.viewportChanged();
    vi.advanceTimersByTime(200);
    expect(painted).not.toHaveBeenCalled();
    active = true;
    kernel.activeChanged();
    expect(painted).toHaveBeenCalledOnce();
    expect(balanced).toHaveBeenCalledOnce();
  });

  it('activation can consume resize before its timer without publishing twice', () => {
    kernel.viewportChanged();
    active = true;
    kernel.activeChanged();
    expect(painted).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(200);
    expect(painted).toHaveBeenCalledOnce();
  });

  it('balance requests execute directly while scrolling to latest', () => {
    active = true;
    (kernel as unknown as LayoutProbe).scrollingToLatest = true;
    kernel.refresh();
    expect(balanced).toHaveBeenCalledOnce();
    kernel.refresh();
    expect(balanced).toHaveBeenCalledTimes(2);
  });

  it('destroy cancels delayed measurement and rejects later requests', () => {
    kernel.viewportChanged();
    kernel.destroy();
    active = true;
    vi.advanceTimersByTime(200);
    kernel.refresh();
    kernel.activeChanged();
    expect(painted).not.toHaveBeenCalled();
    expect(balanced).not.toHaveBeenCalled();
  });
});
