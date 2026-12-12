import type { Mock } from 'vitest';
/**
 * ChatBoxScroller (manual anchor · array index) unit tests.
 *
 * The kernel is framework-agnostic and only interacts via the CbElement + CbSource interfaces, so the tests drive it
 * with mocks:
 *  - controllableHooks: a real div + Object.defineProperty(offsetHeight), createItem(item, prev).
 *  - fakeSource: N msgs (0 oldest .. N-1 newest), cursor getOlder/getNewer, ascending return.
 * content.scrollHeight / viewport.clientHeight / scrollTop are fixed via getter/setter; RAF is mocked synchronous.
 *
 * Focus: manual scrollTop compensation (viewport does not jump after loadOlder prepend), ghost rebuild (createItem
 * re-invoked with the new prev), and phase-0 noOlder absorb timing. The msgId cursor verifies that the kernel index is
 * decoupled from the source id.
 */
import {
  ChatBoxScroller,
  CbElement,
  CbItem,
  type CbOptions,
  type CbHooks,
} from './chat-box-scroller';
/** Spec composition helper mirroring the production entrypoint: construct, then bind. */
import { defer, Subscription } from 'rxjs';

function createKernel<T>(
  opts: Omit<CbOptions<T>, 'source' | 'initOpts' | 'isActive'> & {
    isActive?: () => boolean;
    source: CbSource<T>;
    initOpts?: { chatId?: number };
  },
): ChatBoxScroller<T> {
  const { source, initOpts, ...rest } = opts;
  let completion: Subscription | undefined;
  let finish: ((found: boolean) => void) | undefined;
  const kernel = new ChatBoxScroller<T>({ isActive: () => true,
    onScroll: () => {},
    onViewportPaint: () => {},
    onFullyVisibleEnter: () => {},
    onItemMounted: () => {},
    ...rest,
    onWindowJump:
      rest.onWindowJump ??
      ((options) => {
        completion?.unsubscribe();
        finish?.(false);
        kernel.unbind();
        // Test fixtures keep their controllable backing data across windows;
        // each binding receives a distinct source facade over that data.
        kernel.bind({ ...source }, initOpts);
        return new Promise<boolean>((resolve) => {
          finish = resolve;
          completion = defer(() => kernel.openWindow(options)).subscribe({
            next: () => {
              finish = undefined;
              resolve(
                options.kind === 'latest' ||
                  kernel.getMountedGeometry(options.messageId) !== null,
              );
            },
            error: () => {
              finish = undefined;
              resolve(false);
            },
          });
        });
      }),
  });
  kernel.bind(source, initOpts);
  return kernel;
}

import type { CbDemand, CbDemandResult, CbSource } from './cb-source';
import { NEVER, Observable, of, Subject, type Subscriber } from 'rxjs';

function testDemand<T>(
  work: () => Promise<CbItem<T>[]>,
  boundaryOnEmpty = false,
): CbDemand<T> {
  return new Observable((subscriber) => {
    void work().then((items) => {
      if (subscriber.closed || (items.length === 0 && !boundaryOnEmpty)) return;
      subscriber.next(
        items.length > 0 ? { kind: 'items', items } : { kind: 'boundary' },
      );
      subscriber.complete();
    });
  });
}

function sumChildrenHeight(el: HTMLElement): number {
  let s = 0;
  for (const c of Array.from(el.children))
    s += (c as HTMLElement).offsetHeight || 0;
  return s;
}

/** Controllable hooks: createItem(item, prev), fixed height per item (mutable later via setHeight). msgId is the Map key. */
function controllableHooks(itemHeight = 100): {
  hooks: {
    createItem: (
      item: CbItem<number>,
      prev: CbItem<number> | null,
    ) => CbElement<number>;
  };
  setHeight: (id: number, h: number) => void;
} {
  const heights = new Map<string, number>();
  const h0 = (id: string) => heights.get(id) ?? itemHeight;
  return {
    hooks: {
      createItem: (item): CbElement<number> => {
        const id = String(item.id);
        const el = document.createElement('div');
        Object.defineProperty(el, 'offsetHeight', {
          configurable: true,
          get: () => h0(id),
        });
        return {
          el,
          update: () => {},
          predestory: () => {},
          destroy: () => {},
        };
      },
    },
    setHeight: (id: number, h: number) => {
      const key = String(id);
      heights.set(key, h);
    },
  };
}

/** Hooks that record each createItem's (id, prev.id). */
function recordingHooks(itemHeight = 100): {
  hooks: {
    createItem: (
      item: CbItem<number>,
      prev: CbItem<number> | null,
    ) => CbElement<number>;
  };
  calls: {
    id: number;
    prev: number | null;
  }[];
} {
  const calls: {
    id: number;
    prev: number | null;
  }[] = [];
  return {
    hooks: {
      createItem: (item, prev): CbElement<number> => {
        calls.push({ id: item.id, prev: prev ? prev.id : null });
        const el = document.createElement('div');
        Object.defineProperty(el, 'offsetHeight', {
          configurable: true,
          get: () => itemHeight,
        });
        return {
          el,
          update: () => {},
          predestory: () => {},
          destroy: () => {},
        };
      },
    },
    calls,
  };
}

/** Hooks that record createItem vs update so status-morph tests assert in-place update, not recreation.
 *  Tracks the latest data applied per id through EITHER path (create or update). Fixed height (no morph delta). */
function trackingHooks(itemHeight = 100): {
  hooks: {
    createItem: (
      item: CbItem<number>,
      prev: CbItem<number> | null,
    ) => CbElement<number>;
  };
  createCount: () => number;
  createdIds: number[];
  updateCount: () => number;
  dataOf: (id: number) => number;
} {
  let creates = 0;
  const createdIds: number[] = [];
  let updates = 0;
  const dataMap = new Map<string, number>();
  return {
    hooks: {
      createItem: (item): CbElement<number> => {
        creates++;
        createdIds.push(item.id);
        const id = String(item.id);
        dataMap.set(id, item.data);
        const el = document.createElement('div');
        Object.defineProperty(el, 'offsetHeight', {
          configurable: true,
          get: () => itemHeight,
        });
        return {
          el,
          update: (next) => {
            updates++;
            dataMap.set(id, next.data);
          },
          predestory: () => {},
          destroy: () => {},
        };
      },
    },
    createCount: () => creates,
    createdIds,
    updateCount: () => updates,
    dataOf: (id) => dataMap.get(String(id)) ?? -1,
  };
}

/** Live-caching source (mirrors MockItemSource's live path), unlike fakeSource whose pushLive is cache-only and
 *  never returns the items. pushLive appends to `live`; getNewer returns all live items newer than a full cursor
 *  (ascending, the last tagged 'newest' — the global newest moves with each push). init/getOlder operate on a static
 *  `full` (0 oldest .. N-1 newest). For signal-path / async-height-settle tests. */
function liveSource(N: number): CbSource<number> & {
  live: CbItem<number>[];
} {
  const itemAt = (i: number): CbItem<number> | undefined => {
    if (i < 0 || i >= N) return undefined;
    const boundary =
      i === 0
        ? ('oldest' as const)
        : i === N - 1
          ? ('newest' as const)
          : undefined;
    return boundary ? { id: i, data: i, boundary } : { id: i, data: i };
  };
  const slice = (lo: number, hi: number): CbItem<number>[] => {
    const out: CbItem<number>[] = [];
    for (let i = Math.max(0, lo); i < Math.min(N, hi); i++) {
      const it = itemAt(i);
      if (it) out.push(it);
    }
    return out;
  };
  const live: CbItem<number>[] = [];
  const newerWaiters = new Set<{
    cursorId: number;
    count: number;
    subscriber: Subscriber<CbDemandResult<number>>;
  }>();
  const itemsAfter = (cursorId: number, count: number): CbItem<number>[] =>
    live.filter((item) => item.id > cursorId).slice(0, count);
  const pumpNewer = (): void => {
    for (const waiter of Array.from(newerWaiters)) {
      const items = itemsAfter(waiter.cursorId, waiter.count);
      if (items.length === 0) continue;
      newerWaiters.delete(waiter);
      waiter.subscriber.next({ kind: 'items', items });
      waiter.subscriber.complete();
    }
  };
  const src: CbSource<number> = {
    loadWindow: async (request) => {
      if (request.kind === 'around') return [];
      const start = Math.max(0, N - request.count);
      const out = slice(start, N);
      if (out.length) {
        if (start === 0) out[0] = { ...out[0], boundary: 'oldest' };
        out[out.length - 1] = { ...out[out.length - 1], boundary: 'newest' };
      }
      return out;
    },
    requestMessagesForEmptyWindow: () => NEVER,
    requestOlder: (cursorId, count) =>
      testDemand(async () => {
        const k = cursorId;
        const out = slice(k - count, k);
        if (out.length && k - count <= 0)
          out[0] = { ...out[0], boundary: 'oldest' };
        return out;
      }, true),
    requestNewer: (cursorId, count) => {
      return new Observable((subscriber) => {
        const items = itemsAfter(cursorId, count);
        if (items.length > 0) {
          subscriber.next({ kind: 'items', items });
          subscriber.complete();
          return undefined;
        }
        const waiter = { cursorId, count, subscriber };
        newerWaiters.add(waiter);
        return () => {
          newerWaiters.delete(waiter);
        };
      });
    },
    pushLive: (items) => {
      for (const it of items) live.push(it);
      pumpNewer();
    },
    destroy: () => {},
  };
  return Object.assign(src, { live });
}

/** Source-driven live updates for kernel tests. requestNewer stays pending until pushLive makes
 * matching cached items available, mirroring HttpItemSource's long-lived newer demand. */
function pushedSource(base: CbSource<number>): CbSource<number> {
  const live: CbItem<number>[] = [];
  let newerHighWater = -Infinity;
  const waiters = new Set<{
    accepts: (item: CbItem<number>) => boolean;
    count: number;
    subscriber: Subscriber<CbDemandResult<number>>;
  }>();
  const available = (
    accepts: (item: CbItem<number>) => boolean,
    count: number,
  ) =>
    live
      .filter((item) => accepts(item) && item.id > newerHighWater)
      .slice(0, count);
  const isReady = (items: CbItem<number>[], count: number) =>
    items.length >= count ||
    items.some(
      (item) => item.boundary === 'newest' || item.boundary === 'both',
    );
  const pump = () => {
    for (const waiter of Array.from(waiters)) {
      const items = available(waiter.accepts, waiter.count);
      if (!isReady(items, waiter.count)) continue;
      waiters.delete(waiter);
      newerHighWater = Math.max(newerHighWater, ...items.map(item => item.id));
      waiter.subscriber.next({ kind: 'items', items });
      waiter.subscriber.complete();
    }
  };
  const demand = (
    accepts: (item: CbItem<number>) => boolean,
    count: number,
  ): CbDemand<number> =>
    new Observable((subscriber) => {
      const items = available(accepts, count);
      if (isReady(items, count)) {
        newerHighWater = Math.max(newerHighWater, ...items.map(item => item.id));
        subscriber.next({ kind: 'items', items });
        subscriber.complete();
        return;
      }
      const waiter = { accepts, count, subscriber };
      waiters.add(waiter);
      return () => {
        waiters.delete(waiter);
      };
    });
  return {
    ...base,
    requestMessagesForEmptyWindow: (count) => demand(() => true, count),
    requestNewer: (cursorId, count) =>
      demand((item) => item.id > cursorId, count),
    pushLive: (items) => {
      live.push(...items);
      pump();
    },
  };
}

/** Fake source: N msgs (0 oldest .. N-1 newest). Cursor getOlder/getNewer, ascending return. */
function fakeSource(N: number): CbSource<number> & {
  gets: () => number;
  newers: () => number;
} {
  const itemAt = (i: number): CbItem<number> | undefined => {
    if (i < 0 || i >= N) return undefined;
    const boundary =
      N === 1
        ? ('both' as const)
        : i === 0
          ? ('oldest' as const)
          : i === N - 1
            ? ('newest' as const)
            : undefined;
    return boundary ? { id: i, data: i, boundary } : { id: i, data: i };
  };
  const slice = (lo: number, hi: number): CbItem<number>[] => {
    const out: CbItem<number>[] = [];
    for (let i = Math.max(0, lo); i < Math.min(N, hi); i++) {
      const it = itemAt(i);
      if (it) out.push(it);
    }
    return out;
  };
  let gets = 0;
  let newers = 0;
  const src: CbSource<number> = {
    loadWindow: async (request) => {
      switch (request.kind) {
        case 'cached':
        case 'latest':
          return slice(N - request.count, N);
        case 'start':
          return slice(0, request.count);
        case 'around': {
          const index = request.messageId;
          if (index < 0 || index >= N) return [];
          return slice(
            index - request.olderCount + 1,
            index + 1 + request.newerCount,
          );
        }
      }
    },
    requestMessagesForEmptyWindow: () => NEVER,
    requestOlder: (cursorId, count) =>
      testDemand(async () => {
        gets++;
        const k = cursorId;
        return slice(k - count, k);
      }, true),
    requestNewer: (cursorId, count) =>
      testDemand(async () => {
        newers++;
        const k = cursorId;
        return slice(k + 1, k + 1 + count);
      }),
    pushLive: (_items) => {
      /* cache-only: direct-mount path mounts the raw items; the signal path uses getNewer */
    },
    destroy: () => {},
  };
  return Object.assign(src, { gets: () => gets, newers: () => newers });
}

/** Controllable-init source: init returns a manually-resolved Promise (tests consecutive-jump gen overtake: in-flight jump dropped). */
function controllableInitSource(N: number): CbSource<number> & {
  resolveInit: (items: CbItem<number>[]) => void;
  initPending: () => number;
  batchAround: (k: number) => CbItem<number>[];
} {
  const itemAt = (i: number): CbItem<number> | undefined => {
    if (i < 0 || i >= N) return undefined;
    const boundary =
      i === 0
        ? ('oldest' as const)
        : i === N - 1
          ? ('newest' as const)
          : undefined;
    return boundary ? { id: i, data: i, boundary } : { id: i, data: i };
  };
  const slice = (lo: number, hi: number): CbItem<number>[] => {
    const out: CbItem<number>[] = [];
    for (let i = Math.max(0, lo); i < Math.min(N, hi); i++) {
      const it = itemAt(i);
      if (it) out.push(it);
    }
    return out;
  };
  const queue: ((items: CbItem<number>[]) => void)[] = [];
  const src: CbSource<number> = {
    loadWindow: () =>
      new Promise<CbItem<number>[]>((resolve) => {
        queue.push(resolve);
      }),
    requestMessagesForEmptyWindow: () => NEVER,
    requestOlder: (c, k) =>
      testDemand(async () => {
        const i = c;
        return slice(i - k, i);
      }, true),
    requestNewer: (c, k) =>
      testDemand(async () => {
        const i = c;
        return slice(i + 1, i + 1 + k);
      }),
    pushLive: (_items) => {
      /* cache-only: direct-mount path mounts the raw items; the signal path uses getNewer */
    },
    destroy: () => {},
  };
  return Object.assign(src, {
    resolveInit: (items: CbItem<number>[]) => {
      const r = queue.shift();
      if (r) r(items);
    },
    initPending: () => queue.length,
    batchAround: (k: number) => [
      ...slice(Math.max(0, k - 49), k + 1),
      ...slice(k + 1, k + 51),
    ],
  });
}

/** Controllable source: getOlder returns a manually-resolved Promise, to test changing scrollTop while getOlder is in flight (reverse fling). */
function controllableSource(N: number): CbSource<number> & {
  gets: () => number;
  resolveOlder: (items?: CbItem<number>[]) => void;
  isPending: () => boolean;
} {
  const itemAt = (i: number): CbItem<number> | undefined => {
    if (i < 0 || i >= N) return undefined;
    const boundary =
      i === 0
        ? ('oldest' as const)
        : i === N - 1
          ? ('newest' as const)
          : undefined;
    return boundary ? { id: i, data: i, boundary } : { id: i, data: i };
  };
  const slice = (lo: number, hi: number): CbItem<number>[] => {
    const out: CbItem<number>[] = [];
    for (let i = Math.max(0, lo); i < Math.min(N, hi); i++) {
      const it = itemAt(i);
      if (it) out.push(it);
    }
    return out;
  };
  let resolver: ((items?: CbItem<number>[]) => void) | null = null;
  let pendingRange = { lo: 0, hi: 0 };
  let gets = 0;
  const src: CbSource<number> = {
    loadWindow: async (request) => {
      switch (request.kind) {
        case 'cached':
        case 'latest':
          return slice(N - request.count, N);
        case 'start':
          return slice(0, request.count);
        case 'around':
          return slice(
            request.messageId - request.olderCount + 1,
            request.messageId + 1 + request.newerCount,
          );
      }
    },
    requestMessagesForEmptyWindow: () => NEVER,
    requestOlder: function (cursorId, count) {
      gets++;
      const k = cursorId;
      pendingRange = { lo: k - count, hi: k };
      return testDemand(
        () =>
          new Promise((resolve) => {
            resolver = (items?: CbItem<number>[]) =>
              resolve(items ?? slice(pendingRange.lo, pendingRange.hi));
          }),
        true,
      );
    },
    requestNewer: (cursorId, count) =>
      testDemand(async () => {
        const k = cursorId;
        return slice(k + 1, k + 1 + count);
      }),
    pushLive: (_items) => {
      /* cache-only: direct-mount path mounts the raw items; the signal path uses getNewer */
    },
    destroy: () => {},
  };
  return Object.assign(src, {
    gets: () => gets,
    resolveOlder: (items?: CbItem<number>[]) => {
      if (resolver) {
        const r = resolver;
        resolver = null;
        r(items);
      }
    },
    isPending: () => resolver !== null,
  });
}

/** Drain asynchronous window loads and ordinary edge deliveries in tests. */
async function flush(n = 30): Promise<void> {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

/** Wait for an observable kernel/source condition instead of guessing how many async hops it needs. */
async function waitFor(
  condition: () => boolean,
  description: string,
  maxTurns = 200,
): Promise<void> {
  for (let turn = 0; turn < maxTurns; turn++) {
    if (condition()) return;
    await Promise.resolve();
  }
  throw new Error(`Timed out waiting for ${description}`);
}

/** Replace the viewport's fixed clientHeight getter with a mutable one (simulate a viewport shrink/grow, e.g. the soft
 *  keyboard opening/closing). Returns a setter. */
function mutableVh(
  viewport: HTMLDivElement,
  initial: number,
): {
  set: (v: number) => void;
} {
  let v = initial;
  Object.defineProperty(viewport, 'clientHeight', {
    configurable: true,
    get: () => v,
  });
  return {
    set: (nv: number) => {
      v = nv;
    },
  };
}

/** Test seam: invoke the viewport-resize handler directly. Changing a mocked clientHeight getter does
 *  not resize the real element, so it cannot trigger the browser's ResizeObserver. */
function reflow(s: ChatBoxScroller<number>): void {
  (
    s as unknown as {
      onViewportResize: () => void;
    }
  ).onViewportResize();
}

type EdgeStateView = {
  active: object | null;
  error: unknown | null;
  retrying: boolean;
};

function edgeState(
  s: ChatBoxScroller<number>,
  direction: 'older' | 'newer',
): EdgeStateView {
  return (s as unknown as Record<string, EdgeStateView>)[`${direction}Demand`];
}

describe('ChatBoxScroller (manual anchor · array index)', () => {
  let viewport: HTMLDivElement;
  let content: HTMLDivElement;
  let scroller: ChatBoxScroller<number> | undefined;
  let rafSpy: Mock;

  beforeEach(() => {
    viewport = document.createElement('div');
    content = document.createElement('div');
    viewport.appendChild(content);
    document.body.appendChild(viewport);
    Object.defineProperty(viewport, 'clientHeight', {
      configurable: true,
      get: () => 600,
    });
    let st = 0;
    Object.defineProperty(viewport, 'scrollTop', {
      configurable: true,
      get: () => st,
      set: (v: number) => {
        st = v;
      },
    });
    Object.defineProperty(content, 'scrollHeight', {
      configurable: true,
      get: () => sumChildrenHeight(content),
    });
    // Geometry tests simulate the browser finishing each scroll immediately;
    // animation interruption is tested separately with a non-settling scroll spy.
    vi.spyOn(viewport, 'scrollTo').mockImplementation(
      (options?: number | ScrollToOptions, y?: number) => {
        if (typeof options === 'number') {
          viewport.scrollLeft = options;
          viewport.scrollTop = y ?? viewport.scrollTop;
        } else {
          viewport.scrollLeft = options?.left ?? viewport.scrollLeft;
          viewport.scrollTop = options?.top ?? viewport.scrollTop;
        }
      },
    );
    // Geometry cases settle immediately; frame-by-frame motion has its own suite.
    vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
      matches: query === '(prefers-reduced-motion: reduce)', media: query, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
    }));
    rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 0;
      });
  });

  afterEach(() => {
    scroller?.destroy();
    scroller = undefined;
    viewport.remove();
    rafSpy;
  });

  it('geometry scroll mock supports coordinates and options without resetting omitted axes', () => {
    viewport.scrollTo(0, 150);
    expect(viewport.scrollTop).toBe(150);
    viewport.scrollTo({ top: 240, behavior: 'smooth' });
    expect(viewport.scrollTop).toBe(240);
    viewport.scrollTo({ left: 0 });
    expect(viewport.scrollTop).toBe(240);
    viewport.scrollTo();
    expect(viewport.scrollTop).toBe(240);
  });

  it('loads while idle and coalesces viewport changes until reactivation', async () => {
    const { hooks } = controllableHooks();
    const height = mutableVh(viewport, 600);
    let active = false;
    scroller = createKernel({ viewport, content, hooks, source: fakeSource(20), isActive: () => active });
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.getInfo().mounted).toBeGreaterThan(0);
    const before = scroller.visitMountedGeometry(() => {});
    height.set(500);
    scroller.viewportChanged();
    height.set(400);
    scroller.viewportChanged();
    scroller.flushViewportResize();
    expect(scroller.visitMountedGeometry(() => {}).viewportHeight).toBe(before.viewportHeight);
    active = true;
    scroller.activeChanged();
    expect(scroller.visitMountedGeometry(() => {}).viewportHeight).toBe(400);
    const offset = viewport.scrollTop;
    active = true;
    scroller.activeChanged();
    expect(viewport.scrollTop).toBe(offset);
  });

  it('retains mounted demand while idle and stages its result until activation', async () => {
    const { hooks } = controllableHooks();
    const delivery = new Subject<CbDemandResult<number>>();
    const source = fakeSource(3);
    source.requestNewer = vi.fn(() => delivery);
    let active = true;
    scroller = createKernel({ viewport, content, hooks, source, isActive: () => active });
    await scroller.openWindow({ kind: 'latest' });
    expect(delivery.observed).toBe(true);
    active = false;
    scroller.activeChanged();
    expect(delivery.observed).toBe(true);
    delivery.next({ kind: 'items', items: [{ id: 3, data: 3, boundary: 'newest' }] });
    expect(scroller.getMountedGeometry(3)).toBeNull();
    active = true;
    scroller.activeChanged();
    await vi.waitFor(() => expect(scroller!.getMountedGeometry(3)).not.toBeNull());
    scroller.unbind();
    expect(delivery.observed).toBe(false);
  });

  it('replaces windows without destroying the source and cancels truly unmounted consumers', async () => {
    const { hooks } = controllableHooks();
    const delivery = new Subject<CbDemandResult<number>>();
    const source = fakeSource(3);
    const dispose = vi.spyOn(source, 'destroy');
    source.requestNewer = () => delivery;
    let active = true;
    scroller = createKernel({ viewport, content, hooks, source, isActive: () => active });
    await scroller.openWindow({ kind: 'latest' });
    expect(delivery.observed).toBe(true);
    const old = scroller.getMountedGeometry(0)!.el;
    active = false;
    scroller.activeChanged();
    await scroller.openWindow({ kind: 'latest' });
    expect(delivery.observed).toBe(false);
    expect(dispose).not.toHaveBeenCalled();
    expect(old.isConnected).toBe(false);
    expect(scroller.getInfo().mounted).toBe(3);
    scroller.unbind();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('prepares without a source and reuses infrastructure across bindings', async () => {
    const { hooks } = controllableHooks();
    const onScroll = vi.fn();
    scroller = new ChatBoxScroller({ isActive: () => true, viewport, content, hooks, onScroll,
      config: {}, onWindowJump: () => Promise.resolve(false), onViewportPaint: () => {},
      onFullyVisibleEnter: () => {}, onItemMounted: () => {} });
    expect(scroller.lifecycleState).toBe('ready');
    await scroller.openWindow({ kind: 'latest' });
    viewport.dispatchEvent(new Event('scroll'));
    expect(content.childElementCount).toBe(0);
    expect(onScroll).not.toHaveBeenCalled();

    const first = fakeSource(3);
    const dispose = vi.spyOn(first, 'destroy');
    scroller.bind(first);
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.getInfo().mounted).toBe(3);
    scroller.unbind();
    scroller.unbind();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(scroller.lifecycleState).toBe('ready');
    expect(content.childElementCount).toBe(0);
    expect(scroller.getFullyVisibleIds()).toEqual([]);
    expect(scroller.getInfo().noNewer).toBe(false);
    onScroll.mockClear();
    scroller.refresh();
    viewport.dispatchEvent(new Event('scroll'));
    expect(onScroll).not.toHaveBeenCalled();

    scroller.bind(fakeSource(2));
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.getInfo().mounted).toBe(2);
    const balance = vi.spyOn(scroller as any, 'balance');
    scroller.refresh();
    await vi.waitFor(() => expect(balance).toHaveBeenCalled());
    scroller.destroy();
    scroller.refresh();
    expect((scroller as any).layoutDestroyed).toBe(true);
    expect(scroller.lifecycleState).toBe('destroyed');
    expect(() => scroller!.bind(fakeSource(1))).toThrow('disposed');
  });

  it.each(['release', 'rebind', 'destroy'] as const)(
    'stops retained rows immediately and flushes presentation on %s',
    async (finish) => {
      const { hooks } = controllableHooks();
      const create = hooks.createItem;
      const rows: Array<{ el: HTMLElement; predestory: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }> = [];
      hooks.createItem = (item, prev) => {
        const row = { ...create(item, prev), predestory: vi.fn(), destroy: vi.fn() };
        rows.push(row);
        return row;
      };
      const source = fakeSource(3);
      const destroySource = vi.spyOn(source, 'destroy');
      const onScroll = vi.fn();
      const disconnect = vi.spyOn(ResizeObserver.prototype, 'disconnect');
      const removeListener = vi.spyOn(viewport, 'removeEventListener');
      scroller = createKernel({ viewport, content, hooks, source, onScroll });
      await scroller.openWindow({ kind: 'latest' });
      scroller.viewportChanged();
      viewport.scrollTop = 123;
      content.style.transform = 'translateY(17.5px)';
      (scroller as any).translateY = 17.5;
      scroller.unbind({ retainPresentation: true });
      scroller.unbind({ retainPresentation: true });
      expect(scroller.lifecycleState).toBe('ready');
      expect(scroller.getInfo().mounted).toBe(0);
      expect(scroller.getFullyVisibleIds()).toEqual([]);
      expect(destroySource).toHaveBeenCalledOnce();
      expect(disconnect).toHaveBeenCalled();
      expect(removeListener).toHaveBeenCalledWith('scroll', expect.any(Function));
      expect((scroller as any).layoutSettleTimer).toBeUndefined();
      expect((scroller as any).arrivalWindowTimer).toBeNull();
      expect((scroller as any).balanceDirty).toBe(false);
      expect(viewport.scrollTop).toBe(123);
      expect(content.style.transform).toBe('translateY(17.5px)');
      for (const row of rows) {
        expect(row.predestory).toHaveBeenCalledOnce();
        expect(row.destroy).not.toHaveBeenCalled();
        expect(row.el.parentElement).toBe(content);
      }
      onScroll.mockClear();
      viewport.dispatchEvent(new Event('scroll'));
      scroller.refresh();
      expect(onScroll).not.toHaveBeenCalled();
      expect(scroller.updateItemData(1, 42)).toBe(false);
      if (finish === 'release') scroller.releasePresentation();
      else if (finish === 'rebind') scroller.bind(fakeSource(2));
      else scroller.destroy();
      scroller.releasePresentation();
      expect(content.style.transform).toBe('');
      for (const row of rows) {
        expect(row.predestory).toHaveBeenCalledOnce();
        expect(row.destroy).toHaveBeenCalledOnce();
        expect(row.el.parentElement).toBeNull();
      }
      if (finish === 'rebind') {
        await scroller.openWindow({ kind: 'latest' });
        expect(scroller.getInfo().mounted).toBe(2);
        scroller.releasePresentation();
        expect(scroller.getInfo().mounted).toBe(2);
      } else expect(content.childElementCount).toBe(0);
    },
  );

  it.each([false, true])(
    'ignores a late initial load after rebind (around=%s)',
    async (around) => {
      const { hooks } = controllableHooks();
      let complete!: (items: CbItem<number>[]) => void;
      const oldSource = fakeSource(3);
      oldSource.loadWindow = () =>
        new Promise((resolve) => {
          complete = resolve;
        });
      scroller = new ChatBoxScroller({ isActive: () => true, viewport, content, hooks,
        config: {}, onWindowJump: () => Promise.resolve(false), onScroll: () => {},
        onViewportPaint: () => {}, onFullyVisibleEnter: () => {}, onItemMounted: () => {} });
      scroller.bind(oldSource);
      const oldInit = scroller.openWindow(
        around
          ? { kind: 'message', anchor: 'center', messageId: 1 }
          : { kind: 'latest' },
      );
      scroller.unbind();
      expect(scroller.lifecycleState).toBe('ready');
      scroller.bind(fakeSource(2));
      await scroller.openWindow({ kind: 'latest' });
      const before = content.innerHTML;
      complete([{ id: 100, data: 100, boundary: 'newest' }]);
      await oldInit;
      expect(scroller.lifecycleState).toBe('steady');
      expect(content.innerHTML).toBe(before);
      expect(scroller.getInfo().newestId).toBe(1);
    },
  );

  it('a late re-anchor finally cannot revive an unbound kernel', async () => {
    const { hooks } = controllableHooks();
    let complete!: (items: CbItem<number>[]) => void;
    const source = fakeSource(3);
    source.loadWindow = () =>
      new Promise((resolve) => {
        complete = resolve;
      });
    scroller = createKernel({ viewport, content, hooks, source });
    const pending = scroller.openWindow({
      kind: 'message',
      anchor: 'center',
      messageId: 1,
    });
    scroller.unbind();
    complete([]);
    await pending;
    expect(scroller.lifecycleState).toBe('ready');
    expect(content.childElementCount).toBe(0);
  });

  it('unbind aborts initial-load ownership and settles without waiting for the source', async () => {
    const { hooks } = controllableHooks();
    const source = fakeSource(3);
    let signal: AbortSignal | undefined;
    source.loadWindow = (request, opts) => {
      signal = opts?.signal;
      return new Promise(() => {});
    };
    scroller = createKernel({ viewport, content, hooks, source });
    const pending = scroller.openWindow({ kind: 'latest' });
    scroller.unbind();
    await pending;
    expect(signal?.aborted).toBe(true);
    expect(scroller.lifecycleState).toBe('ready');
  });

  it('unbind releases edge delivery before notifying source abort handlers', async () => {
    const { hooks } = controllableHooks();
    const source = fakeSource(3);
    const events: string[] = [];
    source.loadWindow = async (request, options) => {
      options?.signal?.addEventListener('abort', () => events.push('abort'), {
        once: true,
      });
      return [{ id: 1, data: 1, boundary: 'both' }];
    };
    source.requestNewer = () =>
      new Observable(() => () => {
        events.push('unsubscribe');
      });
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'latest' });
    scroller.unbind();
    expect(events).toEqual(['unsubscribe', 'abort']);
  });

  it.each([
    { outcome: 'resolve', retainPresentation: false },
    { outcome: 'reject', retainPresentation: false },
    { outcome: 'resolve', retainPresentation: true },
    { outcome: 'reject', retainPresentation: true },
  ])(
    'unbind ends older demand before late $outcome (retained=$retainPresentation)',
    async ({ outcome, retainPresentation }) => {
      const { hooks } = controllableHooks();
      const source = fakeSource(3);
      source.loadWindow = async () => [
        { id: 10, data: 10, boundary: 'newest' },
      ];
      const subscribers: Subscriber<CbDemandResult<number>>[] = [];
      const released = vi.fn();
      source.requestOlder = () =>
        new Observable((subscriber) => {
          subscribers.push(subscriber);
          return released;
        });
      scroller = createKernel({
        viewport,
        content,
        hooks,
        source,
      });
      await scroller.openWindow({ kind: 'latest' });
      expect(subscribers).toHaveLength(1);
      scroller.unbind({ retainPresentation });
      expect(released).toHaveBeenCalledTimes(1);
      const retained = content.innerHTML;
      subscribers[0].next({ kind: 'items', items: [{ id: 8, data: 8 }] });
      expect(content.innerHTML).toBe(retained);
      expect(scroller.getInfo().mounted).toBe(0);
      scroller.bind(fakeSource(2));
      await scroller.openWindow({ kind: 'latest' });
      const before = content.innerHTML;
      for (const subscriber of subscribers) {
        if (outcome === 'resolve')
          subscriber.next({ kind: 'items', items: [{ id: 9, data: 9 }] });
        else subscriber.error(new Error('old backfill failure'));
      }
      await flush();
      expect(content.innerHTML).toBe(before);
      expect(scroller.lifecycleState).toBe('steady');
      expect(scroller.getInfo().newestId).toBe(1);
    },
  );

  it('failed initialization stays unavailable until a fresh source is bound', async () => {
    const { hooks } = controllableHooks();
    const source = fakeSource(3);
    source.loadWindow = async () => {
      throw new Error('initialization failed');
    };
    const older = vi.spyOn(source, 'requestOlder');
    const newer = vi.spyOn(source, 'requestNewer');
    scroller = createKernel({ viewport, content, hooks, source });
    await expect(scroller.openWindow({ kind: 'latest' })).rejects.toThrow(
      'initialization failed',
    );
    expect(scroller.lifecycleState).toBe('unavailable');
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(older).not.toHaveBeenCalled();
    expect(newer).not.toHaveBeenCalled();
    scroller.unbind();
    scroller.bind(fakeSource(2));
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.lifecycleState).toBe('steady');
    expect(scroller.getInfo().mounted).toBe(2);
  });

  it.each(['top', 'center', 'bottom'] as const)(
    'positions the fixed batch at %s before concurrent ordinary edge demand',
    async (anchor) => {
      const { hooks } = controllableHooks(100);
      const source = fakeSource(100);
      source.loadWindow = async () =>
        [49, 50, 51].map((id) => ({ id, data: id }));
      const older = new Subject<CbDemandResult<number>>();
      const newer = new Subject<CbDemandResult<number>>();
      source.requestOlder = vi.fn(() => older);
      source.requestNewer = vi.fn(() => newer);
      scroller = createKernel({ viewport, content, hooks, source });
      await scroller.openWindow({ kind: 'message', messageId: 50, anchor });
      expect(scroller.lifecycleState).toBe('steady');
      expect(scroller.getInfo().mounted).toBe(3);
      expect(source.requestOlder).toHaveBeenCalledTimes(1);
      expect(source.requestNewer).toHaveBeenCalledTimes(1);
      viewport.dispatchEvent(new Event('scroll'));
      expect(source.requestOlder).toHaveBeenCalledTimes(1);
      expect(source.requestNewer).toHaveBeenCalledTimes(1);
      const top = scroller.getMountedGeometry(50)!.top;
      older.next({
        kind: 'items',
        items: [{ id: 48, data: 48, boundary: 'oldest' }],
      });
      expect(scroller.getMountedGeometry(50)!.top).toBe(top);
      scroller.unbind();
      newer.next({ kind: 'items', items: [{ id: 52, data: 52 }] });
      expect(scroller.getInfo().mounted).toBe(0);
    },
  );

  it('subscribes mounted gaps and splices only their interval without replacing outside renderers', async () => {
    const { hooks } = controllableHooks(100);
    const source = fakeSource(100);
    const gap: CbItem<number> = { id: -1, data: -1, displayInterval: { left: 10, right: 50 } };
    source.loadWindow = async () => [
      { id: 10, data: 10, boundary: 'oldest' }, gap,
      ...Array.from({ length: 10 }, (_, i) => ({ id: 51 + i, data: 51 + i,
        ...(i === 9 ? { boundary: 'newest' as const } : {}) })),
    ];
    source.requestNewer = () => NEVER;
    const changes = new Subject<CbItem<number>[]>();
    source.watchInterval = vi.fn(() => changes);
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'cached' });
    await flush();
    expect(source.watchInterval).toHaveBeenCalledWith(gap);
    const prefix = scroller.getMountedGeometry(10)!.el;
    const suffix = scroller.getMountedGeometry(51)!.el;
    viewport.scrollTop = 100; // Gap at the fold: it must not become the stable anchor.
    const suffixTop = scroller.getMountedGeometry(51)!.top;
    changes.next(Array.from({ length: 4 }, (_, i) => ({ id: 47 + i, data: 47 + i })));
    expect(changes.observed).toBe(false);
    expect(scroller.getMountedGeometry(10)!.el).toBe(prefix);
    expect(scroller.getMountedGeometry(51)!.el).toBe(suffix);
    expect(scroller.getMountedGeometry(51)!.top).toBe(suffixTop);
    expect(scroller.getMountedGeometry(-1)).toBeNull();
    expect(scroller.getMountedGeometry(47)).not.toBeNull();
  });

  it('unmounting an interval cancels its consumer and ignores late pages', async () => {
    const { hooks } = controllableHooks(100);
    const source = fakeSource(100);
    source.loadWindow = async () => [
      { id: -1, data: -1, displayInterval: { left: 0, right: 49 }, boundary: 'oldest' },
      { id: 50, data: 50, boundary: 'newest' },
    ];
    source.requestNewer = () => NEVER;
    const changes = new Subject<CbItem<number>[]>();
    source.watchInterval = () => changes;
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'cached' });
    await flush();
    expect(changes.observed).toBe(true);
    scroller.unbind();
    expect(changes.observed).toBe(false);
    changes.next([{ id: 49, data: 49 }]);
    expect(scroller.getInfo().mounted).toBe(0);
  });

  it('pre-destroys a gap and cancels its interval before immediate final disposal', async () => {
    const { hooks } = controllableHooks(100);
    const create = hooks.createItem;
    let gapEl: HTMLElement | undefined;
    const order: string[] = [];
    const predestory = vi.fn(() => {
      order.push('predestory');
      expect(changes.observed).toBe(false);
      expect(scroller!.getMountedGeometry(-1)).toBeNull();
      expect(gapEl?.parentNode).toBe(content);
    });
    const destroy = vi.fn(() => { order.push('destroy'); });
    hooks.createItem = (item, prev) => ({
      ...create(item, prev),
      predestory: item.id === -1 ? predestory : () => {},
      destroy: item.id === -1 ? destroy : () => {},
    });
    const source = fakeSource(100);
    source.loadWindow = async () => [
      { id: -1, data: -1, displayInterval: { left: 0, right: 49 }, boundary: 'oldest' },
      { id: 50, data: 50, boundary: 'newest' },
    ];
    source.requestNewer = () => NEVER;
    const changes = new Subject<CbItem<number>[]>();
    source.watchInterval = () => changes;
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'cached' });
    await flush();
    const el = gapEl = scroller.getMountedGeometry(-1)!.el;
    expect(changes.observed).toBe(true);
    scroller.removeItem(-1);
    expect(predestory).toHaveBeenCalledOnce();
    expect(changes.observed).toBe(false);
    expect(destroy).toHaveBeenCalledOnce();
    expect(order).toEqual(['predestory', 'destroy']);
    expect(el.parentNode).toBeNull();
    expect(scroller.mutateItem(-1, item => item)).toBe(false);
    expect(scroller.updateItemData(-1, 3)).toBe(false);
    changes.next([{ id: 49, data: 49 }]);
    expect(scroller.getMountedGeometry(49)).toBeNull();
    el.dispatchEvent(new Event('animationend'));
    expect(destroy).toHaveBeenCalledOnce();
    expect(el.parentNode).toBeNull();
  });

  it('does not create a queued interval subscription after pre-destruction', async () => {
    const { hooks } = controllableHooks(100);
    const create = hooks.createItem;
    const predestory = vi.fn();
    hooks.createItem = (item, prev) => ({ ...create(item, prev), predestory });
    const source = fakeSource(100);
    source.loadWindow = async () => [
      { id: -1, data: -1, displayInterval: { left: 0, right: 49 }, boundary: 'oldest' },
      { id: 50, data: 50, boundary: 'newest' },
    ];
    source.requestNewer = () => NEVER;
    source.watchInterval = vi.fn(() => NEVER);
    scroller = createKernel({
      viewport, content, hooks, source,
      onScroll: () => { scroller?.removeItem(-1); },
    });
    await scroller.openWindow({ kind: 'cached' });
    await flush();
    expect(predestory).toHaveBeenCalledOnce();
    expect(source.watchInterval).not.toHaveBeenCalled();
  });

  it('finishes sibling removals and DOM disposal even when pre-destruction throws', async () => {
    const { hooks } = controllableHooks();
    const create = hooks.createItem;
    const destroyed: number[] = [];
    hooks.createItem = (item, prev) => ({
      ...create(item, prev),
      predestory: () => { if (item.id === 450) throw new Error('activity'); },
      destroy: () => { destroyed.push(item.id); },
    });
    scroller = createKernel({ viewport, content, hooks, source: fakeSource(500) });
    await scroller.openWindow({ kind: 'latest' });
    destroyed.length = 0;
    expect(() => scroller!.removeItem([450, 451])).toThrow(AggregateError);
    expect(destroyed).toEqual([450, 451]);
    expect(scroller.getMountedGeometry(450)).toBeNull();
    expect(scroller.getMountedGeometry(451)).toBeNull();
    expect(content.querySelector('[data-cb-id="450"], [data-cb-id="451"]')).toBeNull();
    expect(scroller.removeItem([450, 451])).toBe(0);
  });

  it('does not double-dispose or reposition a window rebound during pre-destruction', async () => {
    const { hooks } = controllableHooks();
    const create = hooks.createItem;
    const destroyed = vi.fn();
    let replaced = false;
    hooks.createItem = (item, prev) => ({
      ...create(item, prev),
      predestory: () => {
        if (item.id !== 450 || replaced) return;
        replaced = true;
        expect(scroller!.getMountedGeometry(450)).toBeNull();
        scroller!.unbind();
        scroller!.bind(fakeSource(20));
        viewport.scrollTop = 123;
      },
      destroy: () => { if (item.id === 450) destroyed(); },
    });
    scroller = createKernel({ viewport, content, hooks, source: fakeSource(500) });
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.removeItem([450, 451])).toBe(1);
    expect(destroyed).toHaveBeenCalledOnce();
    expect(viewport.scrollTop).toBe(123);
    expect(scroller.getInfo().mounted).toBe(0);
  });

  it('releases the source and other rows when unbind cleanup fails', async () => {
    const { hooks } = controllableHooks();
    const create = hooks.createItem;
    const disposed: number[] = [];
    let fail = false;
    hooks.createItem = (item, prev) => ({
      ...create(item, prev),
      predestory: () => { if (fail && item.id === 450) throw new Error('activity'); },
      destroy: () => { disposed.push(item.id); },
    });
    const source = fakeSource(500);
    source.destroy = vi.fn();
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'latest' });
    disposed.length = 0;
    const count = scroller.getInfo().mounted;
    fail = true;
    expect(() => scroller!.unbind()).toThrow(AggregateError);
    expect(disposed).toHaveLength(count);
    expect(content.querySelector('[data-cb-id]')).toBeNull();
    expect(source.destroy).toHaveBeenCalledOnce();
    expect(scroller.lifecycleState).toBe('ready');
    expect(() => scroller!.bind(fakeSource(20))).not.toThrow();
  });

  it('continues retained teardown when edge subscription cleanup throws', async () => {
    const { hooks } = controllableHooks();
    const source = fakeSource(3);
    const destroySource = vi.spyOn(source, 'destroy');
    source.requestNewer = () => new Observable(() => () => { throw new Error('edge'); });
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'latest' });
    expect(() => scroller!.unbind({ retainPresentation: true })).toThrow();
    expect(destroySource).toHaveBeenCalledOnce();
    expect((scroller as any).newerDemand.active).toBeNull();
    expect(scroller.getInfo().mounted).toBe(0);
    expect(content.childElementCount).toBe(4);
    scroller.releasePresentation();
    expect(content.childElementCount).toBe(0);
    scroller.bind(fakeSource(2));
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.getInfo().mounted).toBe(2);
  });

  it('retains inert rows even when pre-destruction fails and releases every view once', async () => {
    const { hooks } = controllableHooks();
    const create = hooks.createItem;
    const destroyed = vi.fn();
    hooks.createItem = (item, prev) => ({
      ...create(item, prev),
      predestory: () => { if (item.id === 1) throw new Error('activity'); },
      destroy: () => {
        destroyed(item.id);
        if (item.id === 1) throw new Error('view');
      },
    });
    const source = fakeSource(3);
    const destroySource = vi.spyOn(source, 'destroy');
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'latest' });
    expect(() => scroller!.unbind({ retainPresentation: true })).toThrow(AggregateError);
    expect(destroySource).toHaveBeenCalledOnce();
    expect(scroller.getInfo().mounted).toBe(0);
    expect(destroyed).not.toHaveBeenCalled();
    expect(content.childElementCount).toBe(4);
    expect(() => scroller!.releasePresentation()).toThrow(AggregateError);
    expect(destroyed).toHaveBeenCalledTimes(3);
    expect(content.childElementCount).toBe(0);
    scroller.releasePresentation();
    scroller.destroy();
    expect(destroyed).toHaveBeenCalledTimes(3);
  });

  it('an interval transport error retains history and remount creates a fresh consumer', async () => {
    const { hooks } = controllableHooks(100);
    const source = fakeSource(100);
    const gap: CbItem<number> = {
      id: -1, data: -1, displayInterval: { left: 0, right: 49 }, boundary: 'oldest',
    };
    source.loadWindow = async () => [gap, { id: 50, data: 50, boundary: 'newest' }];
    source.requestNewer = () => NEVER;
    const failed = new Subject<CbItem<number>[]>();
    const retry = new Subject<CbItem<number>[]>();
    source.watchInterval = vi.fn().mockReturnValueOnce(failed).mockReturnValue(retry);
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'cached' });
    await flush();
    failed.error(new Error('offline'));
    expect(scroller.getMountedGeometry(-1)).not.toBeNull();
    expect(scroller.getMountedGeometry(50)).not.toBeNull();
    await scroller.openWindow({ kind: 'cached' });
    await flush();
    expect(source.watchInterval).toHaveBeenCalledTimes(2);
    retry.next([]);
    expect(scroller.getMountedGeometry(-1)).toBeNull();
    expect(scroller.getMountedGeometry(50)).not.toBeNull();
    expect(retry.observed).toBe(false);
  });

  it('arrival loads when the previous latest is mounted even far from the viewport edge', async () => {
    const { hooks } = controllableHooks(100);
    const source = fakeSource(100);
    const changes = new Subject<CbDemandResult<number>>();
    source.requestNewer = vi.fn(() => changes);
    scroller = createKernel({ viewport, content, hooks, source, config: { edge: 1 } });
    await scroller.openWindow({ kind: 'latest' });
    viewport.scrollTop = 500;
    viewport.dispatchEvent(new Event('scroll'));
    scroller.notifyNewerAvailable(99);
    expect(changes.observed).toBe(true);
    changes.next({ kind: 'items', items: [{ id: 100, data: 100, boundary: 'newest' }] });
    expect(scroller.getMountedGeometry(100)).not.toBeNull();
  });

  it('arrival does not request newer when the previous latest is not mounted', async () => {
    const { hooks } = controllableHooks(100);
    const source = fakeSource(100);
    source.loadWindow = async () => [{ id: 1, data: 1, boundary: 'both' }];
    source.requestNewer = vi.fn(() => NEVER);
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'cached' });
    vi.mocked(source.requestNewer).mockClear();
    scroller.notifyNewerAvailable(99);
    expect(source.requestNewer).not.toHaveBeenCalled();
  });

  it('arrival recognizes the previous latest inside a mounted album', async () => {
    const { hooks } = controllableHooks(100);
    const source = fakeSource(100);
    source.loadWindow = async () => [{ id: 97, ids: [97, 98, 99], data: 97, boundary: 'both' }];
    const changes = new Subject<CbDemandResult<number>>();
    source.requestNewer = vi.fn(() => changes);
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'cached' });
    scroller.notifyNewerAvailable(99);
    expect(source.requestNewer).toHaveBeenCalledExactlyOnceWith(99, expect.any(Number));
    changes.next({ kind: 'items', items: [{ id: 100, data: 100, boundary: 'newest' }] });
    expect(scroller.getMountedGeometry(100)).not.toBeNull();
  });

  it('short history stays bottom aligned', async () => {
    const { hooks } = controllableHooks(100);
    const source = fakeSource(1);
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'latest' });
    expect(viewport.scrollTop).toBe(0);
    expect(scroller.getMountedGeometry(0)!.bottom).toBe(600);
  });

  it('goToLatest positions mounted history without replacing its window', async () => {
    const { hooks } = controllableHooks();
    const navigate = vi.fn(async () => true);
    const source = fakeSource(500);
    scroller = createKernel({
      viewport,
      content,
      hooks,
      source,
      onWindowJump: navigate,
    });
    await scroller.openWindow({ kind: 'latest' });
    const tail = scroller.getMountedGeometry(499)!.el;
    viewport.scrollTop = 0;
    expect(await scroller.goToLatest()).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
    expect(scroller.getMountedGeometry(499)!.el).toBe(tail);
    expect(scroller.getMountedGeometry(499)!.top).toBe(500);
  });

  it('goToLatest delegates an unloaded head to the window owner instead of draining pages', async () => {
    const { hooks } = controllableHooks();
    const navigate = vi.fn(async () => true);
    const source = fakeSource(500);
    scroller = createKernel({
      viewport,
      content,
      hooks,
      source,
      onWindowJump: navigate,
    });
    await scroller.openWindow({
      kind: 'message',
      messageId: 250,
      anchor: 'center',
    });
    const before = source.newers();
    // The host acknowledged but did not mount the latest window.
    expect(await scroller.goToLatest()).toBe(false);
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ kind: 'latest' });
    expect(source.newers()).toBe(before);
  });

  it.each([false, true])(
    'ordinary demand drains synchronous short-window pages (anchored=%s)',
    async (anchored) => {
      const { hooks } = controllableHooks(1);
      const source = fakeSource(3);
      source.loadWindow = async () => [
        { id: 1000, data: 1000, boundary: 'newest' },
      ];
      let pages = 0;
      source.requestOlder = (cursor) => {
        pages++;
        const id = cursor - 1;
        return of({
          kind: 'items',
          items: [
            {
              id,
              data: id,
              ...(id === 0 ? { boundary: 'oldest' as const } : {}),
            },
          ],
        });
      };
      scroller = createKernel({
        viewport,
        content,
        hooks,
        source,
        config: { thresholdFloor: 2000, vhExtra: 0 },
      });
      await scroller.openWindow(
        anchored
          ? { kind: 'message', anchor: 'center', messageId: 1000 }
          : { kind: 'latest' },
      );
      expect(pages).toBe(1000);
      expect(scroller.getInfo().oldestId).toBe(0);
      expect(scroller.getInfo().mounted).toBe(1001);
      expect(scroller.lifecycleState).toBe('steady');
    },
    // This stress case measures and lays out a thousand one-row pages. Give
    // parallel browser workers headroom without weakening the drain assertions.
    60000,
  );

  it.each([
    {
      name: 'viewport demand region',
      oldest: 0,
      expectedPages: 15,
      expectedOldest: 85,
    },
    {
      name: 'history boundary',
      oldest: 98,
      expectedPages: 2,
      expectedOldest: 98,
    },
  ])(
    'synchronous fill stops immediately at $name',
    async ({ oldest, expectedPages, expectedOldest }) => {
      const { hooks } = controllableHooks(100);
      const source = fakeSource(3);
      source.loadWindow = async () => [
        { id: 100, data: 100, boundary: 'newest' },
      ];
      const cursors: number[] = [];
      source.requestOlder = (cursor) => {
        cursors.push(cursor);
        const id = cursor - 1;
        return of({
          kind: 'items',
          items: [
            {
              id,
              data: id,
              ...(id === oldest ? { boundary: 'oldest' as const } : {}),
            },
          ],
        });
      };
      scroller = createKernel({
        viewport,
        content,
        hooks,
        source,
        config: { thresholdFloor: 600, vhExtra: 0, edge: 1000 },
      });
      await scroller.openWindow({ kind: 'latest' });
      expect(cursors).toEqual(
        Array.from({ length: expectedPages }, (_, index) => 100 - index),
      );
      expect(scroller.getInfo().oldestId).toBe(expectedOldest);
      expect(scroller.getInfo().mounted).toBe(expectedPages + 1);
      await flush();
      expect(cursors).toHaveLength(expectedPages);
    },
  );

  it('unbind during synchronous fill cancels the queued page and stops requesting successors', async () => {
    const { hooks } = controllableHooks(1);
    const source = fakeSource(3);
    source.loadWindow = async () => [
      { id: 1000, data: 1000, boundary: 'newest' },
    ];
    let pages = 0;
    source.requestOlder = (cursor) => {
      pages++;
      if (pages === 20) scroller!.unbind();
      return of({
        kind: 'items',
        items: [{ id: cursor - 1, data: cursor - 1 }],
      });
    };
    scroller = createKernel({
      viewport,
      content,
      hooks,
      source,
      config: { thresholdFloor: 2000, vhExtra: 0 },
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(pages).toBe(20);
    expect(content.childElementCount).toBe(0);
    expect(scroller.lifecycleState).toBe('ready');
    scroller.bind(fakeSource(2));
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.getInfo().mounted).toBe(2);
  });

  it('unbind unsubscribes an initial-fill demand and settles its pending init', async () => {
    const { hooks } = controllableHooks();
    const source = fakeSource(3);
    source.loadWindow = async () => [{ id: 3, data: 3, boundary: 'newest' }];
    const unsubscribe = vi.fn();
    const subscribed = vi.fn();
    source.requestOlder = () =>
      new Observable(() => {
        subscribed();
        return unsubscribe;
      });
    scroller = createKernel({ viewport, content, hooks, source });
    const pending = scroller.openWindow({ kind: 'latest' });
    await vi.waitFor(() => expect(subscribed).toHaveBeenCalledOnce());
    scroller.unbind();
    await pending;
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(content.childElementCount).toBe(0);
    scroller.bind(fakeSource(2));
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.getInfo().mounted).toBe(2);
  });

  it('init loads the newest batch, pins to bottom, window boundary msgIds correct', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    const info = scroller.getInfo();
    // Initial admission may immediately trim its offscreen overscan. The
    // latest boundary and the viewport's visible messages must still survive.
    expect(info.mounted).toBeGreaterThan(0);
    expect(info.mounted).toBeLessThan(100);
    expect(info.oldestId).toBeGreaterThan(400);
    expect(info.newestId).toBe(499);
    expect(scroller.getMountedGeometry(499)!.bottom).toBe(viewport.clientHeight);
    expect(info.atBottom).toBe(true);
    expect(info.noNewer).toBe(true); // boundary newest absorbed (anchor)
    expect(info.noOlder).toBe(false); // not yet at the oldest
  });

  it.each([
    { name: 'newest', options: { kind: 'latest' as const } },
    {
      name: 'anchor',
      options: {
        kind: 'message' as const,
        anchor: 'center' as const,
        messageId: 1,
      },
    },
  ])(
    '$name init emits fully-visible entries without requiring a user scroll',
    async ({ options }) => {
      const { hooks } = controllableHooks();
      const entered: number[] = [];
      scroller = createKernel<number>({
        viewport,
        content,
        hooks,
        source: fakeSource(3),
        onFullyVisibleEnter: (entries) =>
          entered.push(...entries.map((entry) => entry.item.id)),
      });

      await scroller.openWindow(options);

      expect(entered).toEqual([0, 1, 2]);
      // A tracker reset during a native foreground transition can recover the
      // existing viewport without requiring another visible-enter event.
      expect(scroller.getFullyVisibleIds()).toEqual([0, 1, 2]);
      expect(entered).toEqual([0, 1, 2]);
    },
  );

  it('exposes mounted viewport geometry from cached heights including short-list bottom alignment', async () => {
    const controlled = controllableHooks(100);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks: controlled.hooks,
      source: fakeSource(3),
    });
    await scroller.openWindow({ kind: 'latest' });

    const rows: Array<{
      id: number;
      top: number;
      bottom: number;
    }> = [];
    const viewportGeometry = scroller.visitMountedGeometry((row) => {
      rows.push({ id: row.item.id, top: row.top, bottom: row.bottom });
    });
    expect(viewportGeometry.contentAlignmentOffset).toBe(300);
    expect(rows).toEqual([
      { id: 0, top: 300, bottom: 400 },
      { id: 1, top: 400, bottom: 500 },
      { id: 2, top: 500, bottom: 600 },
    ]);

    controlled.setHeight(0, 120);
    expect(scroller.getMountedGeometry(1)).toEqual(
      expect.objectContaining({ top: 400, bottom: 500, height: 100 }),
    );
  });

  it('init does not mount rows when destroyed during the fetch (no orphan injection into reused content)', async () => {
    // Regression: init()'s normal path (startMsgId === null) awaits source.loadWindow() and once OMITTED the post-await
    // `destroyed` check that openAround already had. A coordinator teardown/re-init overtaking the fetch would
    // destroy() this scroller mid-flight; the dead scroller's init() then resumed and mountBatch()ed its batch into
    // the shared content element a NEWER scroller now owned — rows no live scroller tracked (orphans), inflating
    // scrollHeight past totalH and corrupting scroll anchoring. The fix mirrors openAround's guard; this pins it.
    const src = controllableInitSource(20);
    const { hooks } = controllableHooks(100);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    const p = scroller.openWindow({ kind: 'latest' }); // startMsgId null → awaits the controllable init (pending)
    expect(src.initPending()).toBe(1);
    scroller.destroy(); // overtaken mid-fetch, exactly like teardownKernel/reset→reinit
    src.resolveInit(src.batchAround(10)); // fetch resolves → init() resumes past its await
    await p; // let the post-await continuation run
    expect(content.querySelectorAll('[data-cb-id]').length).toBe(0); // the dead scroller mounted NOTHING
  });

  it('unmountAll throws (dev) when content holds an untracked [data-cb-id] orphan', () => {
    // Pins the invariant guard: if any path ever leaves an orphan, the kernel must FAIL LOUD (throw) rather than
    // silently sweep — sweeping would leak the orphan host's Angular ref/ResizeObserver AND mask the root cause.
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(50),
    });
    const orphan = document.createElement('div');
    orphan.setAttribute('data-cb-id', '999'); // a kernel-tagged row the scroller never mounted/tracked
    content.appendChild(orphan);
    expect(() => scroller!.destroy()).toThrowError(/orphaned row/);
    orphan.remove(); // tidy the shared DOM; the instance is already dead (state set pre-throw)
    scroller = undefined; // skip afterEach's re-destroy
  });

  it('a signal in the init-fetch window is saved + replayed once after init (not dropped)', async () => {
    // Models the race: a message arrives DURING init's initial source.loadWindow(-1) HTTP fetch — it MISSES the
    // snapshot, so it's known only via its SSE signal. The source's init is deferred (the window) + it can
    // grow a newer id mid-flight. Before the fix, runMessageSignal's `!noNewer && !primed` branch DROPPED
    // this signal; now it's saved (coalesced) and init replays it once.
    let top = 99; // highest existing id; grows when a message "arrives"
    let resolveInitFn: ((items: CbItem<number>[]) => void) | null = null;
    let newerCalls = 0;
    const item = (i: number): CbItem<number> =>
      i === 0
        ? { id: i, data: i, boundary: 'oldest' }
        : i === top
          ? { id: i, data: i, boundary: 'newest' }
          : { id: i, data: i };
    const slice = (lo: number, hi: number): CbItem<number>[] => {
      const out: CbItem<number>[] = [];
      for (let i = Math.max(0, lo); i < Math.min(top + 1, hi); i++)
        out.push(item(i));
      return out;
    };
    const src: CbSource<number> = {
      loadWindow: (request) =>
        request.kind === 'latest'
          ? new Promise((r) => {
              resolveInitFn = r;
            })
          : Promise.resolve([]),
      requestMessagesForEmptyWindow: () => NEVER,
      requestOlder: () => testDemand(async () => [], true), // no older fill — keep the test focused on the init batch
      requestNewer: (c, k) =>
        testDemand(async () => {
          newerCalls++;
          return slice(c + 1, c + 1 + k);
        }),
      pushLive: () => {},
      destroy: () => {},
    };
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });

    const initP = scroller.openWindow({ kind: 'latest' }); // bottom-pin: source.loadWindow(-1) deferred → the init-fetch window
    await flush();
    expect(resolveInitFn).not.toBeNull(); // init's initial fetch is still in flight

    // Snapshot taken BEFORE the arrival (ids 80..99, 99 = newest) — what init's query returned.
    const snapshot = slice(80, 100);
    expect(snapshot.at(-1)!.id).toBe(99);

    // A message (id 100) arrives during the window + its signal fires (would be DROPPED before the fix).
    top = 100;
    // The source's pending newer demand observes the arrival directly.

    // init resolves with the pre-arrival snapshot (id 100 missed it).
    resolveInitFn!(snapshot);
    resolveInitFn = null;
    await initP;
    await flush();

    // The saved signal was replayed once init primed → loadNewer → getNewer → id 100 mounted (recovered).
    expect(newerCalls).toBeGreaterThanOrEqual(1);
    expect(scroller!.getInfo().newestId).toBe(100);
  });

  it.each([false, true])(
    'followBottom=%s controls arrivals without changing initial positioning',
    async (followBottom) => {
      const { hooks } = controllableHooks();
      const source = pushedSource(fakeSource(100));
      scroller = createKernel({
        viewport,
        content,
        hooks,
        source,
        config: { followBottom, thresholdFloor: 20000 },
      });
      await scroller.openWindow({ kind: 'latest' });
      await flush();
      const before = viewport.scrollTop;
      source.pushLive([{ id: 100, data: 100, boundary: 'newest' }]);
      await flush();
      await new Promise((r) => setTimeout(r, 220));
      await flush();
      expect(scroller.getInfo().newestId).toBe(100);
      expect(viewport.scrollTop).toBe(before + (followBottom ? 100 : 0));
    },
  );

  it('keeps bottom animation through its asynchronous scroll events and a second page, but yields to user input', async () => {
    vi.mocked(window.matchMedia).mockImplementation(query => ({
      matches: false, media: query, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true,
    }));
    const { hooks } = controllableHooks(100);
    const source = pushedSource(fakeSource(100));
    scroller = createKernel({ viewport, content, hooks, source,
      config: { thresholdFloor: 20000 } });
    await scroller.openWindow({ kind: 'latest' });
    await flush();
    const frames = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    rafSpy.mockImplementation((callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id); });
    const kernel = scroller as unknown as {
      setScrollTopProgrammatic(top: number): void;
      isFollowingBottom(): boolean;
      commitNewerDelivery(result: CbDemandResult<number>): void;
      animator: { isRunning: boolean };
    };
    viewport.scrollTop -= 100;
    await scroller.goToLatest();
    kernel.setScrollTopProgrammatic(viewport.scrollTop + 20);
    viewport.dispatchEvent(new Event('scroll'));
    expect(kernel.animator.isRunning).toBe(true);
    expect(kernel.isFollowingBottom()).toBe(true);
    kernel.commitNewerDelivery({ kind: 'items', items: [{ id: 100, data: 100, boundary: 'newest' }] });
    let now = performance.now();
    for (let frame = 0; frame < 100 && kernel.animator.isRunning; frame++) {
      now += 16;
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(now);
      viewport.dispatchEvent(new Event('scroll'));
    }
    expect(kernel.animator.isRunning).toBe(false);
    // The original target stays approved until the fixed arrival window expires.
    expect(scroller.isPinnedToBottom()).toBe(false);
    await new Promise(resolve => setTimeout(resolve, 130));
    for (let frame = 0; frame < 100 && kernel.animator.isRunning; frame++) {
      now += 16;
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(now);
      viewport.dispatchEvent(new Event('scroll'));
    }
    expect(scroller.isPinnedToBottom()).toBe(true);
    viewport.scrollTop -= 100;
    await scroller.goToLatest();
    viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
    expect(kernel.animator.isRunning).toBe(false);
    expect(kernel.isFollowingBottom()).toBe(false);
  });

  it.each([420, 421])('uses measured batch height %s at the seventy-percent boundary', async (height) => {
    const { hooks, setHeight } = controllableHooks();
    const source = pushedSource(fakeSource(100));
    scroller = createKernel({ viewport, content, hooks, source,
      config: { thresholdFloor: 20000 } });
    await scroller.openWindow({ kind: 'latest' });
    await flush();
    const before = viewport.scrollTop;
    setHeight(100, height);
    source.pushLive([{ id: 100, data: 100, boundary: 'newest' }]);
    await flush();
    await new Promise((r) => setTimeout(r, 250));
    await flush();
    expect(viewport.scrollTop).toBe(before + (height === 420 ? height : 20));
    const arrival = content.querySelector<HTMLElement>('[data-cb-id="100"]')!;
    expect(arrival).not.toBeNull();
    expect(arrival.matches('.cb-pending, .cb-enter, .cb-enter-above')).toBe(false);
    expect(arrival.getAnimations({ subtree: true })).toEqual([]);
  });

  it('measures tail presentation migration in the arrival transaction', async () => {
    const { hooks, setHeight } = controllableHooks();
    const source = pushedSource(fakeSource(100));
    let previous: number | undefined;
    scroller = createKernel({ viewport, content, source,
      hooks: { ...hooks, updateTailPresentation: (newest) => {
        const id = newest?.id;
        if (id === previous) return [];
        const changed: HTMLElement[] = [];
        for (const [target, height] of [[previous, 100], [id, 140]] as const) {
          if (target === undefined) continue;
          setHeight(target, height);
          const el = content.querySelector<HTMLElement>(`[data-cb-id="${target}"]`);
          if (el) changed.push(el);
        }
        previous = id;
        return changed;
      } }, config: { thresholdFloor: 20000 },
    });
    await scroller.openWindow({ kind: 'latest' });
    await flush();
    const before = viewport.scrollTop;
    source.pushLive([{ id: 100, data: 100, boundary: 'newest' }]);
    await flush();
    await new Promise((r) => setTimeout(r, 220));
    await flush();
    expect(viewport.scrollTop).toBe(before + 100);
    expect(scroller.getMountedGeometry(99)!.height).toBe(100);
    expect(scroller.getMountedGeometry(100)!.height).toBe(140);
  });

  it('debounces external reflow, blocks new demand, and remeasures without scrolling', async () => {
    const { hooks, setHeight } = controllableHooks();
    const source = pushedSource(fakeSource(100));
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'latest' });
    const target = scroller.getMountedGeometry(90)!;
    viewport.scrollTop += target.top - viewport.clientHeight - 100;
    expect(scroller.getMountedGeometry(90)!.top).toBeGreaterThan(viewport.clientHeight);
    const before = viewport.scrollTop;
    vi.useFakeTimers();
    try {
      scroller.viewportChanged();
      setHeight(90, 140);
      await vi.advanceTimersByTimeAsync(150);
      scroller.viewportChanged();
      const demand = vi.spyOn(source, 'requestOlder');
      (scroller as unknown as { startOlderDemand(): void }).startOlderDemand();
      expect(demand).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(199);
      expect(scroller.getMountedGeometry(90)!.height).toBe(100);
      await vi.advanceTimersByTimeAsync(1);
      expect(scroller.getMountedGeometry(90)!.height).toBe(140);
      expect(viewport.scrollTop).toBe(before);
    } finally { vi.useRealTimers(); }
  });

  it('starts settling on viewport width changes and cancels the timer on unbind', async () => {
    const { hooks } = controllableHooks();
    let width = 600;
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, get: () => width });
    scroller = createKernel({ viewport, content, hooks, source: fakeSource(100) });
    await scroller.openWindow({ kind: 'latest' });
    reflow(scroller);
    width = 480;
    reflow(scroller);
    const state = scroller as unknown as { layoutSettleTimer?: unknown };
    expect(state.layoutSettleTimer).toBeDefined();
    scroller.unbind();
    expect(state.layoutSettleTimer).toBeUndefined();
  });

  it('flushes pending external geometry before a replacement captures its anchor', async () => {
    const { hooks, setHeight } = controllableHooks();
    scroller = createKernel({ viewport, content, hooks, source: fakeSource(100) });
    await scroller.openWindow({ kind: 'latest' });
    viewport.scrollTop = 5000;
    scroller.viewportChanged();
    setHeight(40, 160);
    scroller.mutateItem(60, item => ({ ...item }));
    expect(scroller.getMountedGeometry(40)!.height).toBe(160);
    // The remeasure preserves the reading anchor, not its obsolete absolute offset.
    expect(viewport.scrollTop).toBe(5060);
    expect((scroller as unknown as { layoutSettleTimer?: unknown }).layoutSettleTimer).toBeUndefined();
  });

  it.each([420, 421])('applies the 70 percent growth gate to a replacement growing by %s', async (growth) => {
    const { hooks, setHeight } = controllableHooks();
    scroller = createKernel({ viewport, content, hooks, source: fakeSource(100) });
    await scroller.openWindow({ kind: 'latest' });
    const before = scroller.getMountedGeometry(99)!;
    vi.mocked(viewport.scrollTo).mockClear();
    scroller.mutateItem(99, item => {
      setHeight(99, 100 + growth);
      return { ...item };
    });
    // Oversized arrivals release the pin immediately; reduced motion snaps the peek.
    expect(scroller.getMountedGeometry(99)!.top).toBe(before.top - (growth === 420 ? 0 : 20));
    await new Promise(resolve => setTimeout(resolve, 130));
    expect(scroller.getMountedGeometry(99)!.top).toBe(before.top - (growth === 420 ? growth : 20));
    expect(viewport.scrollTo).not.toHaveBeenCalled();
  });

  it('retargets an unfinished bottom follow but stops following after user input', async () => {
    const { hooks } = controllableHooks();
    const source = pushedSource(fakeSource(100));
    scroller = createKernel({ viewport, content, hooks, source,
      config: { thresholdFloor: 20000 } });
    await scroller.openWindow({ kind: 'latest' });
    await flush();
    vi.mocked(viewport.scrollTo).mockImplementation((options?: number | ScrollToOptions) => {
      if (typeof options === 'object' && options.behavior === 'instant')
        viewport.scrollTop = options.top ?? viewport.scrollTop;
    });
    source.pushLive([{ id: 100, data: 100, boundary: 'newest' }]);
    await flush();
    await new Promise((r) => setTimeout(r, 220));
    await flush();
    expect(viewport.scrollTop).toBe(9500);
    source.pushLive([{ id: 101, data: 101, boundary: 'newest' }]);
    await flush();
    await new Promise((r) => setTimeout(r, 220));
    await flush();
    expect(viewport.scrollTop).toBe(9600);
    viewport.scrollTop = 9450;
    viewport.dispatchEvent(new Event('scroll'));
    source.pushLive([{ id: 102, data: 102, boundary: 'newest' }]);
    await flush();
    await new Promise((r) => setTimeout(r, 220));
    await flush();
    expect(viewport.scrollTop).toBe(9450);
  });

  it('checks followBottom when an in-flight arrival is delivered', async () => {
    const { hooks } = controllableHooks();
    const source = pushedSource(fakeSource(100));
    scroller = createKernel({
      viewport,
      content,
      hooks,
      source,
      config: { thresholdFloor: 20000 },
    });
    await scroller.openWindow({ kind: 'latest' });
    await flush();
    const before = viewport.scrollTop;
    scroller.setFollowBottom(false);
    source.pushLive([{ id: 100, data: 100, boundary: 'newest' }]);
    await flush();
    expect(viewport.scrollTop).toBe(before);
  });

  it('does not follow the first arriving batch after an empty initialization', async () => {
    const { hooks } = controllableHooks();
    const source = pushedSource(fakeSource(0));
    scroller = createKernel({
      viewport,
      content,
      hooks,
      source,
      config: { followBottom: false, thresholdFloor: 20000 },
    });
    await scroller.openWindow({ kind: 'latest' });
    await flush();
    source.pushLive(
      Array.from({ length: 20 }, (_, id) => ({
        id,
        data: id,
        ...(id === 19 ? { boundary: 'newest' as const } : {}),
      })),
    );
    await flush();
    expect(scroller.getInfo().newestId).toBe(19);
    expect(viewport.scrollTop).toBe(0);
  });

  it.each([false, true])(
    'message window establishes live demand even without its target (missing=%s)',
    async (missing) => {
      const { hooks } = controllableHooks();
      const source = fakeSource(3);
      if (missing) source.loadWindow = async () => [{ id: 2, data: 2 }];
      const subscribed = vi.fn();
      const released = vi.fn();
      source.requestNewer = () =>
        new Observable(() => {
          subscribed();
          return released;
        });
      scroller = createKernel({ viewport, content, hooks, source });
      await scroller.openWindow({
        kind: 'message',
        messageId: 1,
        anchor: 'center',
      });
      expect(subscribed).toHaveBeenCalledOnce();
      scroller.unbind();
      expect(released).toHaveBeenCalledOnce();
    },
  );

  it.each(['older', 'newer'] as const)(
    'a synchronous %s source failure becomes retryable edge state',
    async (direction) => {
      const { hooks } = controllableHooks();
      const source = fakeSource(3);
      source.loadWindow = async () => [{ id: 1, data: 1 }];
      const fail = vi.fn(() => {
        throw new Error('synchronous source failure');
      });
      if (direction === 'older') source.requestOlder = fail;
      else source.requestNewer = fail;
      scroller = createKernel({
        viewport,
        content,
        hooks,
        source,
        config: {},
      });
      await scroller.openWindow({ kind: 'latest' });
      expect(fail).toHaveBeenCalledOnce();
      if (direction === 'older') scroller.retryOlder();
      else scroller.retryNewer();
      expect(fail).toHaveBeenCalledTimes(2);
    },
  );

  it('a newest init snapshot still establishes one persistent newer demand', async () => {
    let resolveInitFn: ((items: CbItem<number>[]) => void) | null = null;
    let newerCalls = 0;
    const item = (i: number): CbItem<number> =>
      i === 0
        ? { id: i, data: i, boundary: 'oldest' }
        : i === 99
          ? { id: i, data: i, boundary: 'newest' }
          : { id: i, data: i };
    const slice = (lo: number, hi: number): CbItem<number>[] => {
      const out: CbItem<number>[] = [];
      for (let i = Math.max(0, lo); i < Math.min(100, hi); i++)
        out.push(item(i));
      return out;
    };
    const src: CbSource<number> = {
      loadWindow: (request) =>
        request.kind === 'latest'
          ? new Promise((r) => {
              resolveInitFn = r;
            })
          : Promise.resolve([]),
      requestMessagesForEmptyWindow: () => NEVER,
      requestOlder: () => testDemand(async () => [], true),
      requestNewer: (c, k) =>
        testDemand(async () => {
          newerCalls++;
          return slice(c + 1, c + 1 + k);
        }),
      pushLive: () => {},
      destroy: () => {},
    };
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });

    const initP = scroller.openWindow({ kind: 'latest' });
    await flush();
    // Signal for seq 99 — which the snapshot (80..99) already includes. Saved max-seq = 99.
    // No kernel signal is needed; the init snapshot already contains this high-water mark.
    const snapshot = slice(80, 100); // ids 80..99, 99 = newest → newestMounted = 99
    resolveInitFn!(snapshot);
    resolveInitFn = null;
    await initP;
    await flush();

    // The lower region always owns a cancellable newer waiter, including at the known newest edge.
    expect(newerCalls).toBe(1);
    expect(scroller!.getInfo().newestId).toBe(99);
  });

  it('scrolling to the top edge → loadOlder triggers getOlder, mounts older, oldestId moves older', async () => {
    const { hooks } = controllableHooks();
    const src = fakeSource(500);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    const oldestBefore = scroller.getInfo().oldestId!;
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(src.gets()).toBeGreaterThan(0);
    // older mounted: oldestId index is smaller (older); after trim the window may scroll further, so oldestId can be even older
    expect(scroller.getInfo().oldestId!).toBeLessThanOrEqual(oldestBefore);
  });

  it('manually compensates scrollTop after an older prepend without jumping', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    viewport.scrollTop = 50;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    // loadOlder prepends above the viewport → scrollTop must be += the mounted height (> 50, not 0)
    expect(viewport.scrollTop).toBeGreaterThan(50);
  });

  it('after reaching the oldest boundary, further up-scroll → no more getOlder (noOlder breaker)', async () => {
    const { hooks } = controllableHooks();
    const src = fakeSource(120); // only 120 items: init 100 + one fill batch reaches the oldest
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    for (let i = 0; i < 5; i++) {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event('scroll'));
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(scroller.getInfo().noOlder).toBe(true);
    const getsAtBoundary = src.gets();
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(src.gets()).toBe(getsAtBoundary);
  });

  it('a small source live update follows the bottom', async () => {
    const { hooks } = controllableHooks();
    const src = pushedSource(fakeSource(500));
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    src.pushLive([{ id: 700, data: -1, boundary: 'newest' }]);
    await flush();
    await new Promise((r) => setTimeout(r, 220));
    await flush();
    const info = scroller.getInfo();
    expect(info.newestId).toBe(700);
    expect(info.atBottom).toBe(true);
  });

  // The reported "retry a pending send while a new message arrives → the new message renders UNDER the viewport".
  // Root cause: a live/newer item's real height settles AFTER positionAtBottom already ran — the create-item height path
  // is a ResizeObserver that fires post-render (image/data/font settle), so the kernel measured a placeholder height
  // at mount, pinned to that (shorter) bottom, then the late growth extended the content below the fold with no
  // re-pin. A below-viewport item growing while pinned must preserve tail attachment.
  it('onElHeight re-pins to bottom when a tail item grows after pin (async height settle — retry+new-message pin failure)', async () => {
    const source = liveSource(10);
    const { hooks, setHeight } = controllableHooks(100); // 100px real items
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source,
    });
    await scroller.openWindow({ kind: 'latest' }); // m-0..m-9 (1000px), pinned at bottom (scrollTop = 400)

    // A live message arrives via the signal path. Pre-set a placeholder height (20) so measurePending reads 20 at
    // mount (models the pre-render measure before the RO reports the real height).
    setHeight(701, 20);
    source.pushLive([{ id: 701, data: 99 }]);
    await flush();
    await scroller.smoothScrollToMessage(701); // Position a mounted target without loading history.
    expect(scroller.getMountedGeometry(701)!.bottom).toBe(600);

    // The live item's real height settles asynchronously (RO fire) — AFTER positionAtBottom ran.
    setHeight(701, 200); // grew by 180

    // Without the re-pin, the grown tail sinks below the fold (scrollTop stayed 420 while scrollHeight became 1200).
    // With the fix, onElHeight re-pins to the bottom for a below-viewport item growth while pinned.
    expect(scroller.getMountedGeometry(701)!.bottom).toBe(600);
  });

  // Net test for the OTHER onElHeight branch (above-fold growth → compensate, not pin). Currently untested: the
  // async-settle test above only covers the below-fold + pinned path. Mid-window positioning avoids arming an edge
  // load/trim so the compensate delta is observable in isolation.
  it('explicit replacements preserve the viewport midpoint message', async () => {
    const { hooks, setHeight } = controllableHooks(100);
    scroller = createKernel({
      viewport,
      content,
      hooks,
      // Isolate replacement geometry from window trimming.
      config: { thresholdFloor: 12000 },
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    viewport.scrollTop = 2000;
    const before = scroller.getMountedGeometry(422)!;
    scroller.mutateItem(422, item => {
      setHeight(422, 150);
      return { ...item };
    });
    expect(scroller.getMountedGeometry(422)!.top).toBe(before.top);
    expect(viewport.scrollTop).toBe(2000);
    scroller.mutateItem(425, item => {
      setHeight(425, 130);
      return { ...item };
    });
    expect(scroller.getMountedGeometry(422)!.top).toBe(before.top);
    expect(viewport.scrollTop).toBe(2000);
  });

  it('an explicit above-fold replacement preserves the visible reading position', async () => {
    const { hooks, setHeight } = controllableHooks(100);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      // Keep the above-fold replacement target mounted throughout navigation.
      config: { thresholdFloor: 12000 },
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499 mounted, pinned at bottom (scrollTop 9400)
    scroller.smoothScrollToMessage(450); // Mid-window (scrollTop = 5000), outside edge demand.
    const stBefore = viewport.scrollTop;
    scroller.mutateItem(430, item => {
      setHeight(430, 150);
      return { ...item };
    });
    expect(viewport.scrollTop).toBe(stBefore + 50); // the growth pushed content down; scrollTop followed to keep the fold put
  });

  it('paints native scroll immediately while window maintenance is resize-gated', async () => {
    const { hooks } = controllableHooks(100);
    const paint = vi.fn();
    scroller = createKernel<number>({
      viewport, content, hooks, source: fakeSource(40),
      onViewportPaint: paint,
    });
    await scroller.openWindow({ kind: 'latest' });
    scroller.viewportChanged();
    paint.mockClear();
    viewport.scrollTop = 500;
    viewport.dispatchEvent(new Event('scroll'));
    expect(paint).toHaveBeenCalledOnce();
  });

  it('balance trimming preserves surviving visible row geometry and paints the committed window', async () => {
    const { hooks } = controllableHooks(100);
    const paint = vi.fn();
    scroller = createKernel<number>({
      viewport, content, hooks, source: fakeSource(100),
      config: { initBatch: 100, thresholdFloor: 12000, vhExtra: 0, edge: 100 },
      onViewportPaint: paint,
    });
    await scroller.openWindow({ kind: 'latest' });
    viewport.scrollTop = 4000;
    const before = scroller.getMountedGeometry(42)!.top;
    // Change only the host threshold to isolate trimming from scroll/delivery.
    const kernel = scroller as unknown as {
      cfg: { thresholdFloor: number };
      balance(): void;
    };
    kernel.cfg.thresholdFloor = 1000;
    paint.mockImplementation(() => {
      expect(scroller!.getMountedGeometry(42)!.top).toBe(before);
      expect(scroller!.getInfo().oldestId).toBeGreaterThan(0);
    });
    kernel.balance();
    expect(paint).toHaveBeenCalled();
    expect(scroller.getMountedGeometry(42)!.top).toBe(before);
  });

  it('trims an oversized mounted window using the host threshold', async () => {
    const { hooks } = controllableHooks(100);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(40),
      config: { initBatch: 40, thresholdFloor: 1000, vhExtra: 0, edge: 100 },
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.getInfo().mounted).toBeLessThan(40);
    expect(scroller.getInfo().newestId).toBe(39);
    expect(scroller.getInfo().oldestId).toBeGreaterThan(0);
  });

  it('trim: repeated loadOlder keeps the window stable, no unbounded growth (viewport buffer preserved)', async () => {
    const { hooks } = controllableHooks(); // 100px/item
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(5000),
    });
    await scroller.openWindow({ kind: 'latest' });
    const totals: number[] = [];
    for (let i = 0; i < 10; i++) {
      viewport.scrollTop = 0;
      viewport.dispatchEvent(new Event('scroll'));
      await Promise.resolve();
      await Promise.resolve();
      if (i >= 5) totals.push(sumChildrenHeight(content));
    }
    // trim keeps a viewport buffer (loadOlder's compensateAbove pushes st up → total ≈ st+vh+edge, > threshold 6000,
    //  not "just past threshold"). Core goal: repeated loadOlder is stable, no unbounded growth (last < threshold*3,
    //  last-5 spread < 500).
    expect(totals[totals.length - 1]).toBeLessThan(6000 * 3);
    expect(Math.max(...totals) - Math.min(...totals)).toBeLessThan(500);
  });

  it('measurePending removes cb-pending from mounted elements', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(content.querySelectorAll('.cb-pending').length).toBe(0);
  });

  // ── Phase 0: noOlder absorb timing (absorbed only after revalidate passes, preventing a fling-back from falsely locking) ──

  it('phase 0: a batch containing the oldest boundary is not mounted on reverse fling → noOlder not locked, getOlder still works back at top', async () => {
    const { hooks } = controllableHooks();
    const src = controllableSource(120); // init 100 → first getOlder returns m-0..m-19 (contains oldest m-0)
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.getInfo().noOlder).toBe(false);

    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    await Promise.resolve();
    expect(src.isPending()).toBe(true);

    // reverse fling: leave the top edge (> edge=1000) + scrollDir becomes down
    viewport.scrollTop = 2000;
    viewport.dispatchEvent(new Event('scroll'));
    await Promise.resolve();

    src.resolveOlder();
    await Promise.resolve();
    expect(scroller.getInfo().noOlder).toBe(false); // before the fix this was locked to true (bug)

    const getsBefore = src.gets();
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    await Promise.resolve();
    expect(src.gets()).toBeGreaterThan(getsBefore);
  });

  it('first batch finishes positioned while ordinary older demand remains pending', async () => {
    const { hooks } = controllableHooks(); // 100px items
    const src = controllableSource(500); // getOlder resolved manually
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
      config: { initBatch: 20, edge: 2000 },
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.lifecycleState).toBe('steady');
    expect(scroller.getInfo().mounted).toBe(20);
    expect(src.isPending()).toBe(true);
    expect(scroller!.getInfo().atBottom).toBe(true);
    expect(scroller!.getInfo().newestId).toBe(499);
    src.resolveOlder();
    await flush();
    expect(scroller!.getInfo().atBottom).toBe(true); // still viewing the global newest after the fill completes
    expect(scroller!.getInfo().newestId).toBe(499);
    expect(scroller!.getInfo().mounted).toBeGreaterThan(20);
    expect(scroller!.getInfo().mounted).toBeLessThanOrEqual(70);
    expect(scroller.getMountedGeometry(499)!.bottom).toBe(viewport.clientHeight);
  });

  it('does not request older outside its demand region; scrolling to top preserves position', async () => {
    const { hooks } = controllableHooks();
    const src = fakeSource(500);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
      config: { initBatch: 20 },
    });

    await scroller.openWindow({ kind: 'latest' });

    expect(src.gets()).toBe(0);
    expect(scroller.getInfo().mounted).toBe(20);
    expect(scroller.getInfo().newestId).toBe(499);
    expect(scroller.getInfo().atBottom).toBe(true);

    viewport.scrollTop = 0;
    const visiblePositions = scroller.getFullyVisibleIds().map((id) => ({
      id,
      top: scroller!.getMountedGeometry(id)!.top,
    }));
    viewport.dispatchEvent(new Event('scroll'));
    await flush();

    expect(src.gets()).toBe(1);
    expect(scroller.getInfo().oldestId).toBeGreaterThanOrEqual(430);
    expect(scroller.getInfo().oldestId).toBeLessThan(480);
    // The former ghost becomes a real row; already visible messages retain their positions.
    for (const { id, top } of visiblePositions)
      expect(scroller.getMountedGeometry(id)!.top).toBe(top);
    expect(scroller.getInfo().atBottom).toBe(false);
  });

  it.each([0, 350])(
    'older demand preserves delivery-time composer geometry and user scroll (history offset=%s)',
    async (historyOffset) => {
      const { hooks } = controllableHooks();
      const source = controllableSource(500);
      scroller = createKernel<number>({
        viewport,
        content,
        hooks,
        source,
        config: { initBatch: 20, edge: 3000, followBottom: false },
      });
      await scroller.openWindow({ kind: 'latest' });
      const cap = content.querySelector<HTMLElement>('.cb-bottom-reserve')!;
      let capH = 62;
      Object.defineProperty(cap, 'offsetHeight', {
        configurable: true,
        get: () => capH,
      });
      const resize = () =>
        (
          scroller as unknown as { onRegionResize: () => void }
        ).onRegionResize();
      resize();
      const before = viewport.scrollTop;
      expect(source.isPending()).toBe(true);

      capH = 298;
      resize();
      expect(viewport.scrollTop).toBe(before + 236);
      viewport.scrollTop -= historyOffset;
      const deliveryTop = viewport.scrollTop;
      const deliveryHeight = content.scrollHeight;
      const visibleIds = scroller.getFullyVisibleIds();

      source.resolveOlder();
      await flush();

      expect(scroller.getInfo().mounted).toBeGreaterThan(20);
      expect(scroller.getInfo().mounted).toBeLessThanOrEqual(70);
      expect(viewport.scrollTop).toBe(
        deliveryTop + content.scrollHeight - deliveryHeight,
      );
      expect(scroller.getFullyVisibleIds()).toEqual(visibleIds);
      expect(scroller.getInfo().atBottom).toBe(historyOffset === 0);
    },
  );

  it('older demand does not consume a composer resize before the tail-cap observer runs', async () => {
    const { hooks } = controllableHooks();
    const source = controllableSource(500);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source,
      config: { initBatch: 20, edge: 3000, followBottom: false },
    });
    await scroller.openWindow({ kind: 'latest' });
    const cap = content.querySelector<HTMLElement>('.cb-bottom-reserve')!;
    let capH = 62;
    Object.defineProperty(cap, 'offsetHeight', {
      configurable: true,
      get: () => capH,
    });
    const resize = () =>
      (scroller as unknown as { onRegionResize: () => void }).onRegionResize();
    resize();
    expect(source.isPending()).toBe(true);

    // Layout has changed, but delivery runs before ResizeObserver reports the new cap height.
    capH = 298;
    source.resolveOlder();
    await flush();
    resize();

    expect(scroller.getInfo().mounted).toBeGreaterThan(20);
    expect(scroller.getInfo().mounted).toBeLessThanOrEqual(70);
    expect(scroller.getInfo().atBottom).toBe(true);
    expect(scroller.getMountedGeometry(499)!.bottom).toBe(viewport.clientHeight - capH);
  });

  it('loadOlder trims the newest end → noNewer resets to false (loadNewer can load it back; fixes downward-scroll / pin-to-bottom stall)', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.getInfo().noNewer).toBe(true); // init pinned to bottom = global newest
    // scroll up → loadOlder: prepend older + trimNewer trims the newest end (incl. the global newest m-499)
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(scroller.getInfo().noNewer).toBe(false); // the viewport left the lower region, so the newer demand was cancelled
  });

  it('destroy clears all mounted elements', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(content.children.length).toBeGreaterThan(0);
    scroller.destroy();
    expect(content.children.length).toBe(0);
  });

  // ── Jump to a specific id (smoothScrollToMessage / init({startMsgId})): mounted positioning + unmounted re-seed + centered fill / boundary compensation ──

  it('out-of-window navigation delegates replacement instead of reinitializing the old source', async () => {
    const { hooks } = controllableHooks();
    const source = fakeSource(500);
    const init = vi.spyOn(source, 'loadWindow');
    const replace = vi.fn().mockResolvedValue(true);
    scroller = createKernel({
      viewport,
      content,
      hooks,
      source,
      onWindowJump: replace,
    });
    await scroller.openWindow({ kind: 'latest' });
    const calls = init.mock.calls.length;
    // A successful host response without actually mounting the identity is not a successful jump.
    expect(await scroller.smoothScrollToMessage(10, 0, true)).toBe(false);
    expect(replace).toHaveBeenCalledExactlyOnceWith({
      kind: 'message',
      messageId: 10,
      anchor: 'center',
      highlight: true,
    });
    expect(init).toHaveBeenCalledTimes(calls);
  });

  it('mounted message navigation reveals the nearest edge and leaves visible targets in place', async () => {
    const { hooks } = controllableHooks(); // 100px/item
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' }); // mounts m-400..m-499
    await scroller.smoothScrollToMessage(450); // Above the viewport: reveal the top edge.
    expect(scroller.getMountedGeometry(450)!.top).toBe(0);
    const before = viewport.scrollTop;
    await scroller.smoothScrollToMessage(450);
    expect(viewport.scrollTop).toBe(before);
    await scroller.smoothScrollToMessage(460); // Below the viewport: reveal the bottom edge.
    expect(scroller.getMountedGeometry(460)!.bottom).toBe(viewport.clientHeight);
    await scroller.smoothScrollToMessage(460, 20);
    expect(scroller.getMountedGeometry(460)!.bottom).toBe(viewport.clientHeight - 20);
  });

  it('mounted jumps keep the source and request smooth positioning without reinitialization', async () => {
    const { hooks } = controllableHooks();
    const source = fakeSource(500);
    const init = vi.spyOn(source, 'loadWindow');
    const destroy = vi.spyOn(source, 'destroy');
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'latest' });
    const starts = init.mock.calls.length;
    await scroller.smoothScrollToMessage(450);
    expect(scroller.getMountedGeometry(450)!.top).toBe(0);
    expect(viewport.scrollTo).not.toHaveBeenCalled();
    expect(init).toHaveBeenCalledTimes(starts);
    expect(destroy).not.toHaveBeenCalled();
    scroller.unbind();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('opens a centered mid-history target with surviving history on both sides', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(5000),
    });
    await scroller.openWindow({
      kind: 'message',
      anchor: 'center',
      messageId: 2500,
    });
    const info = scroller.getInfo();
    expect(info.oldestId).toBeGreaterThanOrEqual(2451);
    expect(info.oldestId).toBeLessThan(2500);
    expect(info.newestId).toBeGreaterThan(2500);
    expect(info.newestId).toBeLessThanOrEqual(2550);
    expect(info.noOlder).toBe(false);
    expect(info.noNewer).toBe(false);
    const target = scroller.getMountedGeometry(2500)!;
    expect((target.top + target.bottom) / 2).toBe(viewport.clientHeight / 2);
  });

  it('smoothScrollToMessage not mounted → re-seeds the window around the id, target mounted and centered', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(5000),
    });
    await scroller.openWindow({ kind: 'latest' }); // mounts m-4900..m-4999
    expect(scroller.getMountedGeometry(100)).toBeNull();
    scroller.smoothScrollToMessage(100); // not mounted → async re-seed
    await flush();
    const info = scroller.getInfo();
    expect(info.oldestId).toBeLessThan(100);
    expect(info.newestId).toBeGreaterThan(100);
    const target = scroller.getMountedGeometry(100)!;
    expect((target.top + target.bottom) / 2).toBe(viewport.clientHeight / 2);
  });

  // Regression: jumping to a NON-HEAD member of a merged album must still resolve to its album item.
  // Before the fix, openAround's hasTarget check (item.id === targetId) failed because the album item only
  // carries the head's id → early return → empty viewport. itemHasId now matches any member in CbItem.ids.
  it('smoothScrollToMessage to a non-head album member msgId → resolves to album item, window non-empty (ids member-resolution regression)', async () => {
    const { hooks: baseHooks } = controllableHooks();
    // mergeItems: collapse m-10,m-11,m-12 into one album item (id=head m-10, ids=all three) — mirrors mergeAlbumItems.
    const mergeItems = (items: CbItem<number>[]): CbItem<number>[] => {
      const out: CbItem<number>[] = [];
      let i = 0;
      while (i < items.length) {
        const a = items[i],
          b = items[i + 1],
          c = items[i + 2];
        if (a.id === 10 && b && b.id === 11 && c && c.id === 12) {
          out.push({ ...a, ids: [10, 11, 12] });
          i += 3;
        } else {
          out.push(a);
          i++;
        }
      }
      return out;
    };
    scroller = createKernel<number>({
      viewport,
      content,
      hooks: {
        ...baseHooks,
        mergeItems,
        createItem: (item, prev) => {
          const view = baseHooks.createItem(item, prev);
          for (const id of item.ids ?? [item.id]) {
            const cell = document.createElement('div');
            cell.dataset['mediaMessageId'] = String(id);
            view.el.appendChild(cell);
          }
          return view;
        },
      },
      source: fakeSource(5000),
    });
    await scroller.openWindow({ kind: 'latest' });
    scroller.smoothScrollToMessage(11, 0, true); // non-head album member → pre-fix: hasTarget=false → empty
    await flush();
    const info = scroller.getInfo();
    expect(info.mounted).toBeGreaterThan(0); // regression: was 0 (empty viewport) before fix
    expect(info.oldestId!).toBeLessThanOrEqual(10); // window brackets the album (m-10..m-12)
    expect(info.newestId!).toBeGreaterThanOrEqual(12);
    expect(viewport.scrollTop).toBe(750); // album (idx 10 · topOf 1000 · h 100) centered
    expect(
      content
        .querySelector('[data-cb-id="10"]')
        ?.classList.contains('cb-jump-highlight'),
    ).toBe(false);
    expect(
      content
        .querySelector('[data-media-message-id="11"]')
        ?.classList.contains('cb-jump-highlight-target'),
    ).toBe(true);
  });

  it('uses the last member id of a merged album as the newer cursor', async () => {
    let newerCursor: number | undefined;
    const source: CbSource<number> = {
      loadWindow: async () => [
        { id: 100, data: 1000 },
        { id: 101, data: 1001, boundary: 'newest' as const },
      ],
      requestMessagesForEmptyWindow: () => NEVER,
      requestOlder: () => testDemand(async () => [], true),
      requestNewer: (cursor) =>
        testDemand(async () => {
          newerCursor = cursor;
          return [];
        }),
      pushLive: () => {},
      destroy: () => {},
    };
    const mergeItems = (items: CbItem<number>[]): CbItem<number>[] =>
      items.length === 2 && items[0].id === 100 && items[1].id === 101
        ? [{ ...items[0], ids: [100, 101], boundary: 'newest' }]
        : items;
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks: { ...hooks, mergeItems },
      source,
    });
    await scroller.openWindow({ kind: 'latest' });

    await flush();

    expect(newerCursor).toBe(101);
  });

  it('jump near oldest keeps its fixed seed when the newer edge is outside demand', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(5000),
    });
    await scroller.openWindow({
      kind: 'message',
      anchor: 'center',
      messageId: 5,
    });
    const info = scroller.getInfo();
    expect(info.noOlder).toBe(true);
    expect(info.oldestId).toBe(0);
    expect(info.noNewer).toBe(false);
    expect(info.newestId).toBe(55);
    expect(sumChildrenHeight(content)).toBeLessThan(6000);
  });

  it('jump near newest keeps its fixed seed when the older edge is outside demand', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(5000),
    });
    await scroller.openWindow({
      kind: 'message',
      anchor: 'center',
      messageId: 4995,
    });
    const info = scroller.getInfo();
    expect(info.noNewer).toBe(true);
    expect(info.newestId).toBe(4999);
    expect(info.noOlder).toBe(false);
    expect(info.oldestId).toBe(4946);
    expect(sumChildrenHeight(content)).toBeLessThan(6000);
  });

  it('tiny conversation jump → both sides at boundary, totalH < threshold, no compensation possible, render directly', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(30),
    });
    await scroller.openWindow({
      kind: 'message',
      anchor: 'center',
      messageId: 15,
    });
    const info = scroller.getInfo();
    expect(info.noOlder).toBe(true);
    expect(info.noNewer).toBe(true);
    expect(info.oldestId).toBe(0);
    expect(info.newestId).toBe(29);
    expect(info.mounted).toBe(30);
    expect(sumChildrenHeight(content)).toBeLessThan(6000); // below threshold, both sides at boundary, cannot compensate
  });

  it('short-item jump lets ordinary dual-edge demand fill while preserving the target position', async () => {
    const { hooks } = controllableHooks(10);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(5000),
    });
    await scroller.openWindow({
      kind: 'message',
      anchor: 'center',
      messageId: 2500,
    });
    const targetTop = scroller.getMountedGeometry(2500)!.top;
    await flush();
    const info = scroller.getInfo();
    expect(info.mounted).toBeGreaterThan(100);
    expect(sumChildrenHeight(content)).toBeLessThan(6000);
    expect(scroller.getMountedGeometry(2500)!.top).toBe(targetTop);
    expect(content.querySelector('[data-cb-id="2500"]')).toBeTruthy();
  });

  it('smoothScrollToMessage highlight → target row gets cb-jump-highlight', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    scroller.smoothScrollToMessage(450, 0, true);
    const el = content.querySelector<HTMLElement>('[data-cb-id="450"]');
    expect(el?.classList.contains('cb-jump-highlight')).toBe(true);
  });

  it('mounted newest highlight uses message positioning', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    await scroller.smoothScrollToMessage(499, 0, true);
    const newest = scroller.getInfo().newestId;
    const el = content.querySelector<HTMLElement>(`[data-cb-id="${newest}"]`);
    expect(el?.classList.contains('cb-jump-highlight')).toBe(true);
  });

  // ── Coverage: scrollToTop / refresh / loadNewer (downward load) / openAround boundary / gen overtake ──

  it('scrollToTop → scrollTop=0', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(viewport.scrollTop).toBeGreaterThan(0); // init pinned to bottom
    scroller.scrollToTop();
    expect(viewport.scrollTop).toBe(0);
  });

  it('refresh → re-measures vh + balance, no throw, window still usable', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(() => scroller!.refresh()).not.toThrow();
    // still positionable (kernel intact)
    scroller.smoothScrollToMessage(scroller.getInfo().newestId!);
    expect(viewport.scrollTop).toBeGreaterThanOrEqual(0);
  });

  it('scrolling to the bottom edge → loadNewer triggers getNewer, mounts newer, newestId advances toward newest', async () => {
    const { hooks } = controllableHooks();
    const src = fakeSource(500);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499 pinned to bottom, noNewer=true
    // scroll up: loadOlder → trimNewer trims the newest end → noNewer=false (loadNewer unlocked)
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(scroller.getInfo().noNewer).toBe(false);
    // scroll down to the bottom edge → loadNewer
    const newestBefore = scroller.getInfo().newestId!;
    viewport.scrollTop = content.scrollHeight - 600; // pinned to bottom
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(src.newers()).toBeGreaterThan(0); // getNewer called (loadNewer path)
    expect(scroller.getInfo().newestId!).toBeGreaterThan(newestBefore); // advances toward newest
  });

  it('ordinary newer delivery preserves the old tail and parks at the latest boundary', async () => {
    const { hooks } = controllableHooks();
    const src = fakeSource(500);
    const requests = vi.spyOn(src, 'requestNewer');
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499 pinned to bottom, noNewer=true
    // scroll up: trimNewer trims the newest end → noNewer=false (loadNewer unlocked)
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(scroller.getInfo().noNewer).toBe(false);
    const newestBefore = scroller.getInfo().newestId!;
    // scroll down to the bottom edge (balance-triggered loadNewer, NOT scrollToBottom)
    viewport.scrollTop = content.scrollHeight - 600;
    const before = scroller.getMountedGeometry(newestBefore)!.bottom;
    const calls = src.newers();
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(src.newers()).toBe(calls + 2);
    expect(requests.mock.calls.slice(-2).map(([cursor]) => cursor)).toEqual([newestBefore, 499]);
    expect(scroller.getInfo().noNewer).toBe(true);
    expect(scroller.getMountedGeometry(newestBefore)!.bottom).toBe(before);
    expect(scroller.getInfo().newestId!).toBeGreaterThan(newestBefore);
    const settledCalls = src.newers();
    await flush();
    expect(src.newers()).toBe(settledCalls);
  });

  it('peeks an oversized live arrival, then preserves history-page tails until scrolling back to the edge', async () => {
    const { hooks } = controllableHooks();
    const live = pushedSource(fakeSource(500));
    const cached: CbItem<number>[] = [];
    const requestCursors: number[] = [];
    const source: CbSource<number> = {
      ...live,
      requestNewer: (cursorId, count) => {
        requestCursors.push(cursorId);
        if (requestCursors.length > 30) throw new Error('Newer demand exceeded the test bound');
        const items = cached.filter(item => item.id > cursorId).slice(0, count);
        return items.length ? testDemand(async () => items) : live.requestNewer(cursorId, count);
      },
    };
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source,
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499, pinned; the live newer demand waits at cursor 499
    expect(requestCursors).toEqual([499]);

    const beforePage = scroller.getMountedGeometry(499)!.bottom;
    // The first live page exceeds the arrival budget: trim preserves the anchor,
    // then the immediate oversized-arrival peek moves it up by 20px.
    cached.push(...Array.from({ length: 50 }, (_, i) => ({ id: 600 + i, data: i })));
    source.pushLive(cached);
    await flush();
    await flush();

    const afterFirst = scroller.getInfo();
    expect(afterFirst.newestId).toBeLessThan(649);
    expect(scroller.getMountedGeometry(600)).not.toBeNull();
    expect(scroller.getMountedGeometry(499)!.bottom).toBe(beforePage - 20);
    expect(afterFirst.noNewer).toBe(false);
    expect(requestCursors).toEqual([499]);

    const reach = async (id: number) => {
      for (let attempt = 0; attempt < 8 && scroller!.getInfo().newestId! < id; attempt++) {
        const oldTail = scroller!.getInfo().newestId!;
        viewport.scrollTop = content.scrollHeight - viewport.clientHeight;
        const before = scroller!.getMountedGeometry(oldTail)!.bottom;
        viewport.dispatchEvent(new Event('scroll'));
        await flush();
        await flush();
        expect(scroller!.getMountedGeometry(oldTail)!.bottom).toBe(before);
      }
      expect(scroller!.getInfo().newestId).toBe(id);
      expect(scroller!.getMountedGeometry(id)).not.toBeNull();
    };
    await reach(649);
    for (const start of [650, 700, 750]) {
      const page: CbItem<number>[] = Array.from({ length: 50 }, (_, i) => ({
        id: start + i, data: start + i,
        ...(start === 750 && i === 49 ? { boundary: 'newest' as const } : {}),
      }));
      cached.push(...page);
      source.pushLive(page);
      await reach(start + 49);
    }
    expect(scroller.getInfo().noNewer).toBe(true);
    const settled = requestCursors.length;
    await new Promise(resolve => setTimeout(resolve, 150));
    await flush();
    expect(requestCursors.length).toBe(settled);
  });

  it('reloads trimmed live rows from a cursor-addressable source without moving the old tail', async () => {
    const { hooks } = controllableHooks();
    const live = pushedSource(fakeSource(500));
    const cached: CbItem<number>[] = [];
    const cursors: number[] = [];
    const source: CbSource<number> = {
      ...live,
      requestNewer: (cursor, count) => {
        cursors.push(cursor);
        if (cursors.length > 12) throw new Error('Repeated newer demand exceeded the test bound');
        const available = cached.filter(item => item.id > cursor).slice(0, count);
        return available.length ? testDemand(async () => available) : live.requestNewer(cursor, count);
      },
    };
    scroller = createKernel({ viewport, content, hooks, source });
    await scroller.openWindow({ kind: 'latest' });
    cached.push(...Array.from({ length: 50 }, (_, i) => ({ id: 600 + i, data: i })));
    live.pushLive(cached);
    await flush();
    await flush();
    expect(scroller.getInfo().newestId).toBeLessThan(649);
    const tail = scroller.getInfo().newestId!;
    viewport.scrollTop = content.scrollHeight - viewport.clientHeight;
    const before = scroller.getMountedGeometry(tail)!.bottom;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    await flush();
    expect(cursors).toContain(tail);
    expect(scroller.getMountedGeometry(649)).not.toBeNull();
    expect(scroller.getMountedGeometry(tail)!.bottom).toBe(before);
    const settled = cursors.length;
    await new Promise(resolve => setTimeout(resolve, 150));
    await flush();
    expect(cursors.length).toBe(settled);
  });

  it('goToLatest replaces a window whose newest history was trimmed', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499 pinned to bottom, noNewer=true
    // scroll up: trim the newest end → noNewer=false
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(scroller.getInfo().noNewer).toBe(false);
    // Navigate through the window owner rather than draining pages.
    await scroller.goToLatest();
    await flush();
    expect(scroller.getInfo().noNewer).toBe(true);
    expect(scroller.getInfo().newestId).toBe(499);
    expect(viewport.scrollTop + 600).toBeGreaterThanOrEqual(
      content.scrollHeight - 1,
    ); // pinned to the absolute bottom
  });

  // A live source update must NOT mount when the newer end is trimmed (!noNewer): mounting at the window tail would create a
  // cursor-order gap (live item before the unmounted m-251.. history) and let scrollToBottom→followToNewest chain to the
  // bottom. Cache only; items load in order when scrolling back down.
  it('a live update with a trimmed newer end caches only, no mount, no jump to bottom', async () => {
    const { hooks } = controllableHooks();
    const src = pushedSource(fakeSource(500));
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499 pinned to bottom, noNewer=true
    // scroll up: trim the newest end → noNewer=false (window is back in mid-history)
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(scroller.getInfo().noNewer).toBe(false);
    const mountedBefore = scroller.getInfo().mounted;
    const scrollTopBefore = viewport.scrollTop;
    // WS new message arrives (window in mid-history): cache only, no mount, no scrollToBottom
    src.pushLive([{ id: 702, data: 999, boundary: 'newest' }]);
    await flush();
    expect(scroller.getInfo().mounted).toBe(mountedBefore); // not mounted (prevents an order gap with m-251..)
    expect(viewport.scrollTop).toBe(scrollTopBefore); // no jump to bottom
  });

  it('a missing navigation target reports false but retains returned history and live demand', async () => {
    const { hooks } = controllableHooks();
    const src: CbSource<number> = {
      loadWindow: async () => [
        { id: 1, data: 1 },
        { id: 2, data: 2 },
      ], // missing the target
      requestMessagesForEmptyWindow: () => NEVER,
      requestOlder: () => testDemand(async () => [], true),
      requestNewer: () => testDemand(async () => []),
      pushLive: () => {},
      destroy: () => {},
    };
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    viewport.scrollTop = 37;
    const newer = vi.spyOn(src, 'requestNewer');
    newer.mockClear();
    await expect(scroller.smoothScrollToMessage(9999)).resolves.toEqual(
      false,
    );
    expect(scroller.getInfo().oldestId).toBe(1);
    expect(scroller.getInfo().newestId).toBe(2);
    expect(scroller.getInfo().mounted).toBe(2);
    expect(scroller.lifecycleState).toBe('steady');
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(newer).toHaveBeenCalledWith(2, expect.any(Number));
  });

  it('mounts surrounding history when the positioning target is missing without requesting latest', async () => {
    const { hooks } = controllableHooks();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const source = fakeSource(0);
    const loadWindow = vi.fn<typeof source.loadWindow>().mockResolvedValue([
      { id: 99, data: 99, boundary: 'oldest' },
      { id: 101, data: 101 },
      { id: 102, data: 102, boundary: 'newest' },
    ]);
    source.loadWindow = loadWindow;
    scroller = createKernel<number>({ viewport, content, hooks, source });

    await scroller.openWindow({
      kind: 'message',
      messageId: 100,
      anchor: 'center',
    });

    expect(scroller.getInfo().oldestId).toBe(99);
    expect(scroller.getInfo().newestId).toBe(102);
    expect(scroller.getInfo().mounted).toBe(3);
    expect(scroller.lifecycleState).toBe('steady');
    expect(warning).toHaveBeenCalledWith(
      '[chat-box] skipping unavailable target positioning',
      { messageId: 100 },
    );
    expect(loadWindow).toHaveBeenCalledOnce();
    expect(loadWindow.mock.calls[0][0]).toMatchObject({
      kind: 'around',
      messageId: 100,
    });
    warning.mockRestore();
  });

  it('two jumps in a row → gen guard: the in-flight first jump is dropped, the final window surrounds the second', async () => {
    const { hooks } = controllableHooks();
    const src = controllableInitSource(5000);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    scroller.smoothScrollToMessage(100); // openAround #1: init pending (gen=1)
    scroller.smoothScrollToMessage(200); // openAround #2: ++gen=2, reset, init pending
    expect(src.initPending()).toBe(2);
    src.resolveInit(src.batchAround(100)); // #1 resolve → gen(1)≠2 → dropped
    src.resolveInit(src.batchAround(200)); // #2 resolve → mounts m-151..m-250
    await flush();
    const info = scroller.getInfo();
    expect(info.oldestId).toBeGreaterThanOrEqual(151);
    expect(info.oldestId).toBeLessThan(200);
    expect(info.newestId).toBeGreaterThan(200);
    expect(info.newestId).toBeLessThanOrEqual(250);
    expect(scroller.getMountedGeometry(100)).toBeNull();
    const target = scroller.getMountedGeometry(200)!;
    expect((target.top + target.bottom) / 2).toBe(viewport.clientHeight / 2);
  });

  // ── insertAfter: mid-window insert with no balance + manual scrollTop compensation ──

  it('insertAfter on a non-mounted id → no-op (returns false, no mount, no load)', async () => {
    const { hooks } = controllableHooks();
    const src = fakeSource(500);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    const mountedBefore = scroller.getInfo().mounted;
    const ok = scroller.insertAfter(9999, { id: -1, data: -1 });
    expect(ok).toBe(false);
    expect(scroller.getInfo().mounted).toBe(mountedBefore);
    expect(content.querySelector('[data-cb-id="-1"]')).toBeNull();
    expect(src.gets()).toBe(0); // no balance → no loadOlder
    expect(src.newers()).toBe(1); // the persistent lower-region waiter is unrelated to insertAfter
  });

  it('insertAfter mid-window → mounts at idx+1 in the right DOM position (between target and successor)', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499
    const mountedBefore = scroller.getInfo().mounted;
    const ok = scroller.insertAfter(450, { id: -1, data: -1 });
    expect(ok).toBe(true);
    expect(scroller.getInfo().mounted).toBe(mountedBefore + 1);
    const ids = Array.from(content.children).map(
      (c) => (c as HTMLElement).dataset['cbId'],
    );
    const i = ids.indexOf('450');
    expect(i).toBeGreaterThanOrEqual(0);
    expect(ids[i + 1]).toBe('-1'); // inserted right after the target
    expect(ids[i + 2]).toBe('451'); // successor still after the new item
  });

  it('insertAfter rebuilds the successor with the new prev; the new item is created once with the target as prev', async () => {
    const { hooks, calls } = recordingHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' }); // mounts m-400..m-499 once each
    scroller.insertAfter(450, { id: -1, data: -1 });
    const ins = calls.filter((c) => c.id === -1);
    expect(ins.length).toBe(1);
    expect(ins[0].prev).toBe(450); // new item's prev = target
    const succ = calls.filter((c) => c.id === 451);
    expect(succ.length).toBe(2); // init mount + rebuild
    expect(succ[1].prev).toBe(-1); // rebuilt with prev = the new item
  });

  it('manually compensates an insert above the viewport without triggering balance', async () => {
    const { hooks } = controllableHooks(); // 100px/item
    const src = fakeSource(500);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    const oldest = scroller.getInfo().oldestId!;
    expect(scroller.getMountedGeometry(oldest)!.bottom).toBeLessThan(0);
    const visibleBefore = scroller.getMountedGeometry(499)!.bottom;
    const stBefore = viewport.scrollTop;
    const ok = scroller.insertAfter(oldest, { id: -1, data: -1 });
    expect(ok).toBe(true);
    expect(viewport.scrollTop).toBe(stBefore + 100);
    expect(scroller.getMountedGeometry(499)!.bottom).toBe(visibleBefore);
    expect(src.gets()).toBe(0); // no balance → no loadOlder/loadNewer
    expect(src.newers()).toBe(1); // existing lower-region waiter is independent from the insert
  });

  it('leaves scrollTop unchanged for an insert below the viewport', async () => {
    const { hooks } = controllableHooks(); // 100px/item
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    await scroller.smoothScrollToMessage(450);
    const before = viewport.scrollTop;
    expect(scroller.getMountedGeometry(450)!.top).toBe(0);
    const target = scroller.getInfo().newestId!;
    expect(scroller.getMountedGeometry(target)!.top).toBeGreaterThan(viewport.clientHeight);
    expect(scroller.insertAfter(target, { id: -1, data: -1 })).toBe(true);
    expect(viewport.scrollTop).toBe(before);
    expect(scroller.getMountedGeometry(450)!.top).toBe(0);
  });

  // Regression: a transient inserted at the tail must NOT become the getNewer cursor. Without the cursor guard,
  // loadNewer would call getNewer('ins') → the source can't find it → [] → noNewer falsely locked → newer history
  // never loads. newerCursorId skips transient entries, so the real tail id is used instead.
  it('cursor guard: a transient at the tail does not poison loadNewer', async () => {
    const { hooks } = controllableHooks();
    const src = fakeSource(500);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499, noNewer=true
    // scroll up: loadOlder prepends older + trimNewer trims the newest end → noNewer=false (mid-history)
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(scroller.getInfo().noNewer).toBe(false);
    const tailId = scroller.getInfo().newestId!; // last real mounted item before insert
    // insert AFTER the last mounted item → the transient becomes the new tail
    const ok = scroller.insertAfter(tailId, { id: -1, data: -1 });
    expect(ok).toBe(true);
    expect(scroller.getInfo().newestId).toBe(-1); // transient is now the tail
    // scroll down to the bottom edge → demand triggers loadNewer; cursor must skip the transient
    viewport.scrollTop = content.scrollHeight - 600;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(src.newers()).toBeGreaterThan(0);
    expect(scroller.getInfo().newestId).toBe(-1);
    // Preserving the old tail can move the demand location out of range after one page.
    // Cursor correctness is established by the real successor, not by reaching global newest.
    // A newer real remains immediately above the transient tail. The exact first successor may have been trimmed once
    // the persistent demand reached newest, so assert ordering instead of pinning the test to one retained window item.
    const transient = content.querySelector<HTMLElement>('[data-cb-id="-1"]')!;
    const precedingRealId = Number(
      transient.previousElementSibling?.getAttribute('data-cb-id'),
    );
    expect(precedingRealId).toBeGreaterThan(tailId);
  });

  // ── Immediate rendering, transient-safe trim, confirmation, and removal ──

  it('init and older history mounts have no entry animation', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(content.querySelectorAll('.cb-enter').length).toBe(0);
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(content.querySelectorAll('.cb-enter').length).toBe(0); // scroll-loaded history does not animate either
  });

  it('insertAfter reveals the measured row immediately without an entry animation', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    scroller.insertAfter(450, { id: -1, data: -1 });
    const el = content.querySelector<HTMLElement>('[data-cb-id="-1"]');
    expect(el).not.toBeNull();
    expect(el!.matches('.cb-pending, .cb-enter, .cb-enter-above')).toBe(false);
    expect(el!.getAnimations({ subtree: true })).toEqual([]);
  });

  it('source arrivals render without translating row animations', async () => {
    const { hooks } = controllableHooks();
    const src = pushedSource(fakeSource(500));
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    src.pushLive([{ id: 700, data: -1, boundary: 'newest' }]);
    await flush();
    expect(
      content
        .querySelector<HTMLElement>('[data-cb-id="700"]')
        ?.classList.contains('cb-enter'),
    ).toBe(false);
  });

  it('an immediate insertion does not suspend subsequent source demand', async () => {
    const { hooks } = controllableHooks();
    const src = fakeSource(500);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    const getsBefore = src.gets();
    scroller.insertAfter(400, { id: -1, data: -1 });
    viewport.scrollTop = 0; // top edge → loadOlder would fire if balance ran
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(src.gets()).toBeGreaterThan(getsBefore);
    expect(content.querySelector('.cb-enter, .cb-enter-above')).toBeNull();
  });

  // The user's called-out bug: many transient fakes at the tail must not be eaten by trimNewer when loadOlder fires at
  // the top (transients are not in the source → trimming would permanently lose them).
  it('Phase A: trimNewer skips a transient at the tail (in-flight optimistic survives loadOlder)', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499
    scroller.insertAfter(499, { id: -1, data: -1 }); // transient at the tail
    await flush();
    viewport.scrollTop = 0; // scroll to top → loadOlder + trimNewer
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(scroller.getInfo().newestId).toBe(-1); // transient survived the trim
    expect(content.querySelector('[data-cb-id="-1"]')).not.toBeNull();
  });

  // A source update behind the active cursor is not delivered by the newer waiter.
  it('Phase B: a stale live item does not duplicate a mounted optimistic', async () => {
    const { hooks } = controllableHooks();
    const src = pushedSource(fakeSource(500));
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    const mountedBefore = scroller.getInfo().mounted;
    scroller.insertAfter(499, { id: -1, data: -1 }, { optimistic: true }); // optimistic at tail
    expect(scroller.getInfo().mounted).toBe(mountedBefore + 1);
    src.pushLive([{ id: -1, data: 777 }]);
    await flush();
    expect(scroller.getInfo().mounted).toBe(mountedBefore + 1); // no duplicate
    expect(content.querySelector('[data-cb-id="-1"]')).not.toBeNull();
  });

  // Optimistic→confirmed via source demand: the newer demand pulls the real confirm, mounts it visibly at
  // its true position, then reconcileOptimistic synchronously removes the optimistic duplicate and tags the real
  // cb-confirmed. Height model and mount count stay exact (one entry for the id throughout).
  it('a newer source demand reconciles an optimistic send into its confirmed real', async () => {
    const { hooks } = controllableHooks();
    // getNewer returns the real confirm: a FRESH server id + the SAME clientMessageId as the optimistic (the reconcile
    // key — the kernel pairs them by clientMessageId, not id, since the real's id is brand-new). boundary newest so
    // noNewer is re-absorbed true.
    const base = fakeSource(500);
    const src = pushedSource(base);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499 mounted, noNewer=true
    const mountedBefore = scroller.getInfo().mounted;
    scroller.insertAfter(
      499,
      { id: -1, data: -1, clientMessageId: 'cid-0' },
      { optimistic: true },
    ); // optimistic bubble at the tail (tracked by cid-0)
    expect(scroller.getInfo().mounted).toBe(mountedBefore + 1);
    src.pushLive([
      {
        id: 600,
        data: 777,
        clientMessageId: 'cid-0',
        boundary: 'newest',
      },
    ]);
    await flush();
    // optimistic (pending-0) removed, real (real-0) revealed → the confirmed real remains at the tail — not trimmed.
    expect(content.querySelectorAll('[data-cb-id="-1"]').length).toBe(0);
    expect(content.querySelectorAll('[data-cb-id="600"]').length).toBe(1);
    expect(
      content
        .querySelector('[data-cb-id="600"]')
        ?.classList.contains('cb-confirmed'),
    ).toBe(false); // sending acceptance does not tag history for completion animation
  });

  // Regression (first-send scrollTop bug): after a newer demand reconciles the optimistic into its real, the confirmed
  // real MUST be pinned to the bottom (scrollTop = scrollHeight − vh). The bug: positionAtBottom-after-reconcile left the real
  // below the fold on the FIRST send, subsequent sends correct. This pins both the first and a subsequent send.
  it('newer confirmations preserve the previous formal tail for first and subsequent sends', async () => {
    const { hooks } = controllableHooks();
    const base = fakeSource(500);
    const src = pushedSource(base);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499, noNewer=true

    // --- Send #1 ---
    scroller.insertAfter(
      499,
      { id: -1, data: -1, clientMessageId: 'cid-0' },
      { optimistic: true },
    );
    await scroller.goToLatest();
    const firstAnchorBottom = scroller.getMountedGeometry(499)!.bottom;
    src.pushLive([
      { id: 600, data: 777, clientMessageId: 'cid-0', boundary: 'newest' },
    ]);
    await flush();
    expect(content.querySelectorAll('[data-cb-id="600"]').length).toBe(1);
    expect(scroller.getMountedGeometry(499)!.bottom).toBe(firstAnchorBottom);

    // --- Send #2 (the previously-correct case — must stay correct) ---
    scroller.insertAfter(
      600,
      { id: -1, data: -1, clientMessageId: 'cid-1' },
      { optimistic: true },
    );
    await scroller.goToLatest();
    const secondAnchorBottom = scroller.getMountedGeometry(600)!.bottom;
    src.pushLive([
      { id: 601, data: 777, clientMessageId: 'cid-1', boundary: 'newest' },
    ]);
    await flush();
    expect(content.querySelectorAll('[data-cb-id="601"]').length).toBe(1);
    expect(scroller.getMountedGeometry(600)!.bottom).toBe(secondAnchorBottom);
  });

  // Regression (overlap race, the user-reported "opponent msg inserts between pending / a msg sinks under viewport"):
  // two signals landing in the same microtask window (two onSignal callbacks back-to-back).
  // A second delivery must not be stranded behind a still-active demand. The source
  // drains its live cache synchronously; both messages must render without animation locks.
  it('overlapping source notifications coalesce and drain both items without delaying viewport work', async () => {
    const { hooks } = controllableHooks(40);
    const src = pushedSource(fakeSource(500));
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499, noNewer=true
    await scroller.goToLatest();
    // The explicitly inserted optimistic row survives the unrelated incoming messages.
    scroller.insertAfter(
      499,
      { id: -1, data: -1, clientMessageId: 'cid-0' },
      { optimistic: true },
    );
    await scroller.goToLatest();

    const beforeBurst = scroller.getMountedGeometry(499)!.bottom;
    // Two SSE frames land in the same microtask window: op-1 is cached AFTER the first newer demand
    // sync-drained [op-0] but BEFORE its loadNewer resolves — exactly the one-microtask race window.
    src.pushLive([{ id: 800, data: 100 }]); // partial frame: waiter remains pending
    src.pushLive([{ id: 801, data: 101, boundary: 'newest' as const }]); // boundary makes the accumulated demand satisfiable
    await flush();
    await new Promise((r) => setTimeout(r, 220));
    await flush();

    // Both opponent messages must be mounted (without the fix, op-1 is orphaned in the live cache until the next signal).
    expect(content.querySelectorAll('[data-cb-id="800"]').length).toBe(1);
    expect(content.querySelectorAll('[data-cb-id="801"]').length).toBe(1);
    // Both 40px arrivals follow because their combined growth is below 70%.
    expect(scroller.getMountedGeometry(499)!.bottom).toBe(beforeBurst - 80);
    // No row animation completion is needed before subsequent viewport work.
    expect(content.querySelector('.cb-enter, .cb-enter-above, .cb-move, .cb-leave')).toBeNull();
    const oldestBefore = scroller.getInfo().oldestId!;
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(scroller.getInfo().oldestId!).toBeLessThan(oldestBefore);
  });

  it('partial newer pages retain explicitly inserted optimistic instances through catch-up', async () => {
    const { hooks } = controllableHooks();
    // Backlog source: newer demand drains a queue (page 1 = 50 reals WITHOUT 'newest', page 2 = reals WITH 'newest').
    const batches: CbItem<number>[][] = [
      Array.from({ length: 50 }, (_, i) => ({ id: 600 + i, data: i })),
      Array.from({ length: 10 }, (_, i) => ({
        id: 650 + i,
        data: 50 + i,
        boundary: 'newest' as const,
      })),
    ];
    const src = pushedSource(fakeSource(500));
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499, noNewer=true
    const optA: CbItem<number> = { id: -1, clientMessageId: 'cid-a', data: -1 };
    const optB: CbItem<number> = { id: -2, clientMessageId: 'cid-b', data: -1 };
    scroller.insertAfter(499, optA, { optimistic: true }); // mount for immediate display
    scroller.insertAfter(-1, optB, { optimistic: true });
    expect(content.querySelectorAll('[data-cb-id="-1"]').length).toBe(1);
    expect(content.querySelectorAll('[data-cb-id="-2"]').length).toBe(1);

    const a = content.querySelector('[data-cb-id="-1"]');
    const b = content.querySelector('[data-cb-id="-2"]');
    // An incomplete history page leaves the explicitly mounted optimistic instances.
    src.pushLive(batches.shift()!);
    await flush();
    await flush();
    expect(scroller.getInfo().noNewer).toBe(false);
    expect(content.querySelector('[data-cb-id="-1"]')).toBe(a);
    expect(content.querySelector('[data-cb-id="-2"]')).toBe(b);
    expect(content.querySelectorAll('[data-cb-id="649"]').length).toBe(1); // the 50 backlog reals did mount

    // Reaching newest does not recreate either pending instance.
    src.pushLive(batches.shift()!);
    viewport.scrollTop = content.scrollHeight - 600;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(scroller.getInfo().noNewer).toBe(true);
    expect(content.querySelector('[data-cb-id="-1"]')).toBe(a);
    expect(content.querySelector('[data-cb-id="-2"]')).toBe(b);
    expect(scroller.getInfo().newestId).toBe(-2); // optimistic block is the tail again
  });

  it('a newest-reaching demand keeps an explicitly inserted optimistic item mounted', async () => {
    const { hooks } = controllableHooks();
    const base = fakeSource(500);
    const src: CbSource<number> = {
      ...base,
      requestNewer: () =>
        testDemand(async () => [
          { id: 600, data: 0, boundary: 'newest' as const },
        ]),
      pushLive: () => {},
    };
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' }); // noNewer=true
    const optA: CbItem<number> = { id: -1, clientMessageId: 'cid-a', data: -1 };
    scroller.insertAfter(499, optA, { optimistic: true });
    await flush();
    await flush();
    expect(scroller.getInfo().noNewer).toBe(true);
    expect(content.querySelectorAll('[data-cb-id="-1"]').length).toBe(1); // survived (elevate skipped it — already mounted)
    expect(content.querySelectorAll('[data-cb-id="600"]').length).toBe(1);
  });

  // Matching clientMessageId removes the optimistic duplicate synchronously.
  // Confirmation does not add an entry effect or a sending-status animation to history.
  it('a confirmed real from a newer demand settles without an enter animation', async () => {
    const { hooks } = controllableHooks();
    const base = fakeSource(500);
    const src = pushedSource(base);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    scroller.insertAfter(
      499,
      { id: -1, data: -1, clientMessageId: 'cid-0' },
      { optimistic: true },
    ); // tail bubble tracked by cid-0
    src.pushLive([
      {
        id: 600,
        data: 777,
        clientMessageId: 'cid-0',
        boundary: 'newest',
      },
    ]);
    await flush();
    const real = content.querySelector<HTMLElement>('[data-cb-id="600"]');
    expect(real).not.toBeNull();
    expect(real?.classList.contains('cb-enter-above')).toBe(false); // confirm replaces the optimistic in place → no enter
    expect(real?.classList.contains('cb-enter')).toBe(false); // no from-below enter either
    expect(real?.classList.contains('cb-confirmed')).toBe(false);
    expect(content.querySelector('[data-cb-id="-1"]')).toBeNull(); // optimistic duplicate removed (no two-bubble flash)
  });

  // An unrelated incoming real precedes the optimistic tail without confirming it
  // or scheduling a row animation.
  it('a plain incoming real precedes an optimistic tail without entry effects', async () => {
    const { hooks } = controllableHooks(100);
    const src = pushedSource(fakeSource(500));
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    scroller.insertAfter(
      499,
      { id: -1, data: -1, clientMessageId: 'cid-0' },
      { optimistic: true },
    ); // tail bubble NOT confirmed by real-X
    src.pushLive([{ id: 602, data: 777, boundary: 'newest' as const }]);
    await flush();
    // New content is visible immediately, independent of the optimistic tail.
    expect(
      content
        .querySelector('[data-cb-id="602"]')
        ?.classList.contains('cb-enter-above'),
    ).toBe(false);
    expect(
      content
        .querySelector('[data-cb-id="602"]')
        ?.classList.contains('cb-enter'),
    ).toBe(false);
    // A historical arrival never schedules a sending-task FLIP animation.
    expect(
      content.querySelector('[data-cb-id="-1"]')?.classList.contains('cb-move'),
    ).toBe(false);
    expect(content.querySelector('[data-cb-id="-1"]')).not.toBeNull(); // still mounted (real-X did not confirm it)
  });

  // Fake absorbTail for the number-based kernel spec: data >= 1000 marks an "image"; two images merge by summing (the
  // sum stays >= 1000, so a run of images keeps folding into the same target). data < 1000 is a "non-image" that breaks
  // the run. Mirrors absorbAlbumTail's policy (same sender + both images) without the chat-domain types.
  function numAbsorb(
    target: CbItem<number>,
    incoming: CbItem<number>,
  ): CbItem<number> | null {
    if (target.data < 1000 || incoming.data < 1000) return null;
    return { ...target, data: target.data + incoming.data };
  }

  // Cross-batch image-burst absorb (the core feature): per-batch mergeItems cannot coalesce images that arrive in
  // SEPARATE batches/signals. absorbTail folds a same-"sender" image arriving in a later batch into the running newest
  // image entry — morphed in place (update, not create → no new bubble). fakeSource init data is the index (0..499), all
  // < 1000, so the pre-existing newest is NOT an image and the first image mounts normally before becoming the absorb target.
  it('absorbTail: a same-sender image burst across SEPARATE batches absorbs into one entry (cross-batch coalesce)', async () => {
    const t = trackingHooks();
    const hooks = { ...t.hooks, absorbTail: numAbsorb };
    const batches: CbItem<number>[][] = [
      [{ id: 700, data: 1001, boundary: 'newest' as const }],
      [{ id: 701, data: 1002, boundary: 'newest' as const }],
    ];
    const src = pushedSource(fakeSource(500));
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    const createsAfterInit = t.createCount();

    src.pushLive(batches.shift()!);
    await flush(); // img1 mounts (newest wasn't an image → no absorb)
    expect(t.createdIds.slice(createsAfterInit)).toEqual([700]);
    const albumElement = scroller.getMountedGeometry(700)!.el;

    src.pushLive(batches.shift()!);
    await flush(); // img2 → newest IS img1 → ABSORB
    expect(scroller.getMountedGeometry(700)!.el).toBe(albumElement);
    expect(t.updateCount()).toBe(1); // img1 morphed in place
    expect(t.dataOf(700)).toBe(1001 + 1002); // merged data
    expect(content.querySelectorAll('[data-cb-id="701"]').length).toBe(0); // no separate img2 entry
  });

  // Mixed batch [img, img, text, img]: the leading image run absorbs into the first image; the text breaks the run and
  // mounts normally; the trailing image mounts FRESH (it must not leap back across the text into the first album).
  it('absorbTail: a mixed batch [img, img, text, img] absorbs the leading run, then mounts the rest (no leapfrog)', async () => {
    const t = trackingHooks();
    const hooks = { ...t.hooks, absorbTail: numAbsorb };
    const batch: CbItem<number>[] = [
      { id: 700, data: 1001 },
      { id: 701, data: 1002 },
      { id: 702, data: 5 }, // non-image: breaks the run
      { id: 703, data: 1003, boundary: 'newest' as const }, // after the text → must NOT absorb back into img1
    ];
    const src = pushedSource(fakeSource(500));
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    const createsAfterInit = t.createCount();

    src.pushLive(batch);
    await flush();
    expect(t.createdIds.slice(createsAfterInit)).toEqual([700, 702, 703]);
    expect(t.updateCount()).toBe(1); // only img2 absorbed into img1
    expect(t.dataOf(700)).toBe(1001 + 1002); // img1 grew by img2
    expect(content.querySelectorAll('[data-cb-id="701"]').length).toBe(0); // img2 has no own entry
    expect(content.querySelectorAll('[data-cb-id="703"]').length).toBe(1); // img3 is its OWN entry (no leapfrog)
  });

  // numAbsorb that also propagates clientMessageIds — mirrors absorbAlbumTail's cid-union contract: when an absorbed
  // item is a self-sent confirm, its cid is carried onto the merged album so reconcileOptimistic removes the matching
  // optimistic bubble. (The plain numAbsorb above models pure-incoming absorb, which has no cids.)
  function numAbsorbWithCids(
    target: CbItem<number>,
    incoming: CbItem<number>,
  ): CbItem<number> | null {
    if (target.data < 1000 || incoming.data < 1000) return null;
    const cids = new Set<string>();
    if (target.clientMessageId) cids.add(target.clientMessageId);
    if (target.clientMessageIds)
      for (const c of target.clientMessageIds) cids.add(c);
    if (incoming.clientMessageId) cids.add(incoming.clientMessageId);
    return {
      ...target,
      data: target.data + incoming.data,
      clientMessageIds: cids.size > 0 ? [...cids] : undefined,
    };
  }

  // Regression (the user report): a SELF-SENT image burst absorbed fine for incoming images but NOT for self-sent ones,
  // because every self-sent real is a confirm (its cid matches an in-flight optimistic) and absorb was gated on
  // !confirm. Now a confirm absorbs into the running album, its cid rides onto the album (clientMessageIds), and
  // reconcileOptimistic removes its optimistic — so a self-sent burst collapses into one album, no separate bubbles.
  it('self-sent image burst across SEPARATE signals absorbs into one album; each optimistic reconciled (no duplicate)', async () => {
    const t = trackingHooks();
    const hooks = { ...t.hooks, absorbTail: numAbsorbWithCids };
    const batches: CbItem<number>[][] = [
      [
        {
          id: 600,
          data: 1001,
          clientMessageId: 'cid-a',
          boundary: 'newest' as const,
        },
      ],
      [
        {
          id: 601,
          data: 1002,
          clientMessageId: 'cid-b',
          boundary: 'newest' as const,
        },
      ],
    ];
    const src = pushedSource(fakeSource(500));
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });

    // Send image A: optimistic bubble at the tail tracked by cid-a. The pre-existing newest (m-499, data 499 < 1000) is
    // NOT an image, so real-a cannot absorb → it mounts as a confirm (resortTarget) and reconciles opt-a.
    scroller.insertAfter(
      499,
      { id: -1, data: -1, clientMessageId: 'cid-a' },
      { optimistic: true },
    );
    src.pushLive(batches.shift()!);
    await flush(); // real-a confirms cid-a
    expect(content.querySelectorAll('[data-cb-id="-1"]').length).toBe(0); // opt-a reconciled (removed)
    expect(content.querySelectorAll('[data-cb-id="600"]').length).toBe(1); // real-a mounted once
    expect(
      content
        .querySelector('[data-cb-id="600"]')
        ?.classList.contains('cb-confirmed'),
    ).toBe(false);

    // Send image B: another optimistic (cid-b). real-b's target IS real-a (an image) → it ABSORBS instead of mounting.
    const albumElement = scroller.getMountedGeometry(600)!.el;
    scroller.insertAfter(
      600,
      { id: -1, data: -1, clientMessageId: 'cid-b' },
      { optimistic: true },
    );
    src.pushLive(batches.shift()!);
    await flush(); // real-b absorbed into real-a
    expect(scroller.getMountedGeometry(600)!.el).toBe(albumElement);
    expect(t.updateCount()).toBe(1); // real-a morphed in place
    expect(t.dataOf(600)).toBe(1001 + 1002); // merged data
    expect(content.querySelectorAll('[data-cb-id="601"]').length).toBe(0); // no separate real-b bubble
    expect(content.querySelectorAll('[data-cb-id="-1"]').length).toBe(0); // opt-b reconciled (cid-b rode onto the album)
    expect(content.querySelectorAll('[data-cb-id="600"]').length).toBe(1); // the album endures
  });

  // An absorbed-only demand must still report progress so the demand callback runs optimistic reconciliation — otherwise
  // opt-b would orphan. This is the same flow as the test above, isolated to the B signal with an explicit mount-count
  // check that mounted.length did NOT grow (the only progress was the absorb).
  it('a pure-absorb signal reports progress (n>0) even though mounted[] did not grow → reconcile still runs', async () => {
    const t = trackingHooks();
    const hooks = { ...t.hooks, absorbTail: numAbsorbWithCids };
    const batches: CbItem<number>[][] = [
      [
        {
          id: 600,
          data: 1001,
          clientMessageId: 'cid-a',
          boundary: 'newest' as const,
        },
      ],
      [
        {
          id: 601,
          data: 1002,
          clientMessageId: 'cid-b',
          boundary: 'newest' as const,
        },
      ],
    ];
    const src = pushedSource(fakeSource(500));
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    scroller.insertAfter(
      499,
      { id: -1, data: -1, clientMessageId: 'cid-a' },
      { optimistic: true },
    );
    src.pushLive(batches.shift()!);
    await flush();
    const mountedAfterA = scroller.getInfo().mounted;
    // Add opt-b BEFORE its real arrives, then deliver real-b in a pure-absorb signal.
    scroller.insertAfter(
      600,
      { id: -1, data: -1, clientMessageId: 'cid-b' },
      { optimistic: true },
    );
    src.pushLive(batches.shift()!);
    await flush();
    // mounted[] count is UNCHANGED (real-b absorbed, no new entry), yet opt-b was still reconciled → reconcile ran.
    expect(scroller.getInfo().mounted).toBe(mountedAfterA);
    expect(content.querySelectorAll('[data-cb-id="-1"]').length).toBe(0); // opt-b removed (not orphaned)
  });

  it('a source notification at a trimmed newer end caches only without loading or mounting', async () => {
    const { hooks } = controllableHooks();
    const src = fakeSource(500);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    viewport.scrollTop = 0;
    viewport.dispatchEvent(new Event('scroll'));
    await flush(); // scroll up → noNewer=false
    expect(scroller.getInfo().noNewer).toBe(false);
    const mountedBefore = scroller.getInfo().mounted;
    const newersBefore = src.newers();
    await flush();
    expect(scroller.getInfo().mounted).toBe(mountedBefore); // nothing mounted (cached only; loaded on scroll-back)
    expect(src.newers()).toBe(newersBefore); // getNewer not called (gate: !noNewer → return)
  });

  it('removeItem disposes its row synchronously without an exit effect', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    const mountedBefore = scroller.getInfo().mounted;
    const n = scroller.removeItem(450);
    expect(n).toBe(1);
    expect(scroller.getInfo().mounted).toBe(mountedBefore - 1);
    expect(content.querySelector('[data-cb-id="450"]')).toBeNull();
  });

  it('Phase C: removeItem(not-mounted) returns 0 with no mutation', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    const mountedBefore = scroller.getInfo().mounted;
    expect(scroller.removeItem(9999)).toBe(0);
    expect(scroller.removeItem([9999, 8888])).toBe(0);
    expect(scroller.getInfo().mounted).toBe(mountedBefore);
  });

  it('Phase C: removeItem(array) removes multiple concurrently; an album-member id resolves to the album item', async () => {
    const { hooks } = controllableHooks();
    const mergeItems = (items: CbItem<number>[]): CbItem<number>[] => {
      // collapse m-450,451,452 into one album
      const out: CbItem<number>[] = [];
      let i = 0;
      while (i < items.length) {
        const a = items[i],
          b = items[i + 1],
          c = items[i + 2];
        if (a.id === 450 && b && b.id === 451 && c && c.id === 452) {
          out.push({ ...a, ids: [450, 451, 452] });
          i += 3;
        } else {
          out.push(a);
          i++;
        }
      }
      return out;
    };
    scroller = createKernel<number>({
      viewport,
      content,
      hooks: { ...hooks, mergeItems },
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    const mountedBefore = scroller.getInfo().mounted;
    // m-451 is a non-head album member → resolves to the album item (m-450..452); m-460 is a separate item.
    const n = scroller.removeItem([451, 460]);
    expect(n).toBe(2); // dedup: the album counts once
    await flush();
    expect(scroller.getInfo().mounted).toBe(mountedBefore - 2);
    expect(content.querySelector('[data-cb-id="450"]')).toBeNull(); // whole album gone
  });

  it('notifies body mounts only after registration and drops replaced/unbound callbacks', async () => {
    const { hooks } = controllableHooks();
    const onItemMounted = vi.fn(
      (item: CbItem<number>, element: CbElement<number>) => {
        expect(scroller?.getMountedGeometry(item.id)?.el).toBe(element.el);
        expect(element.el.parentNode).toBe(content);
      },
    );
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(2),
      onItemMounted,
    });
    await scroller.openWindow({ kind: 'latest' });
    await Promise.resolve();
    onItemMounted.mockClear();
    scroller.mutateItem(1, () => ({ id: 1, data: 100 }));
    scroller.mutateItem(1, () => ({ id: 1, data: 200 }));
    expect(onItemMounted).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(onItemMounted).toHaveBeenCalledTimes(1);
    expect(onItemMounted.mock.calls[0][0].data).toBe(200);
    onItemMounted.mockClear();
    scroller.mutateItem(1, () => ({ id: 1, data: 300 }));
    scroller.unbind();
    await Promise.resolve();
    expect(onItemMounted).not.toHaveBeenCalled();
  });

  it('Phase C: mutateItem rebuilds an album without removing its surviving members', async () => {
    const { hooks } = controllableHooks();
    const mergeItems = (items: CbItem<number>[]): CbItem<number>[] => {
      const out: CbItem<number>[] = [];
      for (let i = 0; i < items.length; i++) {
        if (items[i].id === 450) {
          out.push({ ...items[i], ids: [450, 451, 452] });
          i += 2;
        } else out.push(items[i]);
      }
      return out;
    };
    scroller = createKernel<number>({
      viewport,
      content,
      hooks: { ...hooks, mergeItems },
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    const mountedBefore = scroller.getInfo().mounted;
    expect(
      scroller.mutateItem(451, (item) => ({
        ...item,
        ids: [450, 452],
      })),
    ).toBe(true);
    expect(scroller.getInfo().mounted).toBe(mountedBefore);
    expect(content.querySelector('[data-cb-id="450"]')).not.toBeNull();
    expect(scroller.removeItem(452)).toBe(1); // surviving member still resolves to the rebuilt album
  });

  it('Phase C: mutateItem atomically splits a deleted album and preserves the reading anchor', async () => {
    const { hooks } = controllableHooks();
    const destroyed: number[] = [];
    const createItem = vi.fn(
      (item: CbItem<number>, prev: CbItem<number> | null) => {
        const element = hooks.createItem(item, prev);
        if (item.data === -1)
          Object.defineProperty(element.el, 'offsetHeight', { get: () => 24 });
        return {
          ...element,
          destroy: () => {
            destroyed.push(item.id);
          },
        };
      },
    );
    const source = fakeSource(500);
    scroller = createKernel<number>({
      viewport,
      content,
      source,
      hooks: {
        createItem,
        mergeItems: (items) =>
          items.flatMap((item) =>
            item.id === 450
              ? [{ ...item, ids: [450, 451, 452] }]
              : item.id === 451 || item.id === 452
                ? []
                : [item],
          ),
      },
    });
    await scroller.openWindow({ kind: 'latest' });
    scroller.setFollowBottom(false);
    viewport.scrollTop += scroller.getMountedGeometry(470)!.top;
    const anchorBefore = scroller.getMountedGeometry(470)!.top;
    const scrollBefore = viewport.scrollTop;
    const readsBefore = source.gets();
    const mountedBefore = scroller.getInfo().mounted;
    createItem.mockClear();
    expect(
      scroller.mutateItem(451, () => [
        { id: 450, data: 450 },
        { id: 451, data: -1 },
        { id: 452, data: 452 },
      ]),
    ).toBe(true);
    expect(scroller.getInfo().mounted).toBe(mountedBefore + 2);
    expect(viewport.scrollTop).toBe(scrollBefore + 124);
    expect(scroller.getMountedGeometry(470)!.top).toBe(anchorBefore);
    expect(source.gets()).toBe(readsBefore);
    expect(destroyed).toContain(450);
    expect(
      createItem.mock.calls.some(
        ([item, prev]) => item.id === 453 && prev?.id === 452,
      ),
    ).toBe(true);
    expect(scroller.getMountedGeometry(451)?.item.data).toBe(-1);
    expect(scroller.getMountedGeometry(452)?.item.data).toBe(452);
  });

  it('immediate removal does not suspend subsequent viewport work', async () => {
    const { hooks } = controllableHooks();
    const src = fakeSource(500);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    const getsBefore = src.gets();
    scroller.removeItem(400);
    expect(scroller.getMountedGeometry(400)).toBeNull();
    viewport.scrollTop = 0; // top edge → loadOlder would fire if balance ran
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(src.gets()).toBeGreaterThan(getsBefore);
  });

  it('removeItem above the viewport immediately preserves the reading position', async () => {
    const { hooks } = controllableHooks(); // 100px/item
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    const oldest = scroller.getInfo().oldestId!;
    expect(scroller.getMountedGeometry(oldest)!.bottom).toBeLessThan(0);
    const visibleBefore = scroller.getMountedGeometry(499)!.bottom;
    const stBefore = viewport.scrollTop;
    scroller.removeItem(oldest);
    expect(scroller.getMountedGeometry(oldest)).toBeNull();
    expect(viewport.scrollTop).toBe(stBefore - 100);
    expect(scroller.getMountedGeometry(499)!.bottom).toBe(visibleBefore);
  });

  // ── Tail cap: persistent non-message element at the newer edge (mirrors the top ghost; never in mounted[]) ──

  it('tail cap: always the last child of content, exactly one, after init', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    const caps = content.querySelectorAll('.cb-tail-cap');
    expect(caps.length).toBe(0);
    expect(
      content.lastElementChild?.classList.contains('cb-bottom-reserve'),
    ).toBe(true);
    expect(content.querySelector('.cb-pending-transfers')).toBeNull();
    expect(content.lastElementChild?.previousElementSibling?.getAttribute('data-cb-id')).toBe('499');
  });

  it('newer demand failure becomes an amber manual retry and ordinary balance does not retry', async () => {
    const { hooks } = controllableHooks();
    let requests = 0;
    const source = fakeSource(1);
    source.requestNewer = () => {
      requests++;
      return requests === 1
        ? of({ kind: 'error', error: new Error('offline') })
        : of({
            kind: 'items',
            items: [{ id: 1, data: 1, boundary: 'newest' }],
          });
    };
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source,
    });
    await scroller.openWindow({ kind: 'latest' });
    await flush();

    expect(requests).toBe(1);
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(requests).toBe(1);

    scroller.retryNewer();
    await flush();
    expect(requests).toBeGreaterThanOrEqual(2);
  });

  it('retains the live demand while its latest message stays mounted, regardless of viewport proximity', async () => {
    const { hooks } = controllableHooks();
    let cancelled = 0;
    const source = fakeSource(100);
    source.requestNewer = () =>
      new Observable(() => {
        return () => {
          cancelled++;
        };
      });
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source,
    });
    await scroller.openWindow({ kind: 'latest' });
    await flush();
    expect(scroller.getMountedGeometry(99)!.el.classList.contains('cb-ghost')).toBe(false);

    viewport.scrollTop = 3000;
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(cancelled).toBe(0);
    scroller.unbind();
    expect(cancelled).toBe(1);
  });

  it('demand invariant: repeated viewport notifications keep one active demand per direction', async () => {
    const { hooks } = controllableHooks();
    const source = fakeSource(500);
    let requests = 0;
    source.requestNewer = () => {
      requests++;
      return testDemand(() => new Promise(() => {}));
    };
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source,
    });
    await scroller.openWindow({ kind: 'latest' });
    viewport.dispatchEvent(new Event('scroll'));
    viewport.dispatchEvent(new Event('scroll'));
    viewport.dispatchEvent(new Event('scroll'));
    await flush();

    expect(requests).toBe(1);
    expect(edgeState(scroller, 'newer').active).not.toBeNull();
  });

  it('demand invariant: a cancelled stale completion cannot mount or clear its replacement', async () => {
    const { hooks } = controllableHooks();
    const source = fakeSource(500);
    const resolvers: Array<(result: CbDemandResult<number>) => void> = [];
    source.requestNewer = () =>
      new Observable((subscriber) => {
        // Deliberately retain this sender after teardown; RxJS still prevents delivery to the closed observer.
        resolvers.push((result) => subscriber.next(result));
      });
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source,
    });
    await scroller.openWindow({ kind: 'latest' });
    await flush();
    expect(resolvers.length).toBe(1);

    scroller.unbind(); // cancels demand #1 with the old mounted window
    scroller.bind(source);
    await scroller.openWindow({ kind: 'latest' }); // demand #2 belongs to the replacement binding
    await flush();
    expect(resolvers.length).toBe(2);
    const replacement = edgeState(scroller, 'newer').active;

    resolvers[0]({ kind: 'items', items: [{ id: 700, data: 700 }] });
    await flush();
    expect(content.querySelector('[data-cb-id="700"]')).toBeNull();
    expect(edgeState(scroller, 'newer').active).toBe(replacement);
  });

  it('demand invariant: an error preserves boundaries and retry creates exactly one replacement', async () => {
    const { hooks } = controllableHooks();
    const source = fakeSource(500);
    let requests = 0;
    source.requestNewer = () => {
      requests++;
      return requests === 1
        ? of({ kind: 'error', error: new Error('offline') })
        : testDemand(() => new Promise(() => {}));
    };
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source,
    });
    await scroller.openWindow({ kind: 'latest' });
    const boundaryBefore = scroller.getInfo().noNewer;
    await flush();
    expect(scroller.getInfo().noNewer).toBe(boundaryBefore);

    scroller.retryNewer();
    scroller.retryNewer();
    await flush();
    expect(requests).toBe(2);
    expect(edgeState(scroller, 'newer').active).not.toBeNull();
  });

  it('goToLatest delegates navigation instead of retaining a highlight intent', async () => {
    const { hooks } = controllableHooks();
    const source = fakeSource(5000);
    const navigate = vi.fn(async () => false);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source,
      onWindowJump: navigate,
    });
    await scroller.openWindow({
      kind: 'message',
      anchor: 'center',
      messageId: 2500,
    });
    source.requestNewer = () => testDemand(() => new Promise(() => {}));

    await scroller.goToLatest();
    expect(navigate).toHaveBeenCalledExactlyOnceWith({ kind: 'latest' });
  });

  it('ordinary newer demand failure remains retryable without navigation state', async () => {
    const { hooks } = controllableHooks();
    const source = fakeSource(5000);
    let resolveNewer!: (result: CbDemandResult<number>) => void;
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source,
    });
    await scroller.openWindow({
      kind: 'message',
      anchor: 'center',
      messageId: 2500,
    });
    source.requestNewer = () =>
      new Observable((subscriber) => {
        resolveNewer = (result) => subscriber.next(result);
      });
    viewport.scrollTop = content.scrollHeight - 600;
    viewport.dispatchEvent(new Event('scroll'));
    resolveNewer({ kind: 'error', error: new Error('offline') });
    await flush();
    expect(edgeState(scroller, 'newer').error).toBeInstanceOf(Error);
  });

  it('tail cap: gap mode at the global newest (noNewer) — cb-tail-cap--gap, height measured + folded into totalH', async () => {
    const { hooks } = controllableHooks(); // 100px/item
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' }); // pinned to bottom → noNewer=true
    expect(scroller.getInfo().noNewer).toBe(true);
    const cap = content.querySelector<HTMLElement>('.cb-bottom-reserve')!;
    expect(scroller.getMountedGeometry(499)!.el.classList.contains('cb-ghost')).toBe(false);
    expect(cap.offsetHeight).toBe(0); // MEASURED: CSS owns the dimension, the kernel reads offsetHeight
    expect(sumChildrenHeight(content)).toBe(scroller.getInfo().mounted * 100); // zero-height gap is still folded into the content total
  });

  it.each([true, false])(
    'bottom reserve: keyboard open/close preserves bottom with followBottom=%s',
    async (followBottom) => {
      const { hooks } = controllableHooks();
      scroller = createKernel<number>({
        viewport,
        content,
        hooks,
        source: fakeSource(500),
        config: { followBottom },
      });
      await scroller.openWindow({ kind: 'latest' });
      const cap = content.querySelector<HTMLElement>('.cb-bottom-reserve')!;
      let capH = cap.offsetHeight;
      Object.defineProperty(cap, 'offsetHeight', {
        configurable: true,
        get: () => capH,
      });
      const before = viewport.scrollTop;

      capH += 120;
      (
        scroller as unknown as {
          onRegionResize: () => void;
        }
      ).onRegionResize();

      expect(viewport.scrollTop).toBe(before + 120);
      expect(scroller.getInfo().atBottom).toBe(true);

      capH -= 120;
      (
        scroller as unknown as { onRegionResize: () => void }
      ).onRegionResize();
      expect(viewport.scrollTop).toBe(before);
      expect(scroller.getInfo().atBottom).toBe(true);
    },
  );

  it('tail cap: geometry preserves history position and composer attachment independently of content following', async () => {
    const { hooks, setHeight } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
      config: { followBottom: false },
    });
    await scroller.openWindow({ kind: 'latest' });
    const cap = content.querySelector<HTMLElement>('.cb-bottom-reserve')!;
    let capH = cap.offsetHeight;
    Object.defineProperty(cap, 'offsetHeight', {
      configurable: true,
      get: () => capH,
    });
    viewport.scrollTop -= 400;
    const before = viewport.scrollTop;
    for (const height of [298, 0]) {
      capH = height;
      (
        scroller as unknown as { onRegionResize: () => void }
      ).onRegionResize();
      expect(viewport.scrollTop).toBe(before);
      expect(scroller.getInfo().atBottom).toBe(false);
    }

    viewport.scrollTop = content.scrollHeight - 600;
    const bottomBefore = viewport.scrollTop;
    capH = 298;
    (scroller as unknown as { onRegionResize: () => void }).onRegionResize();
    expect(viewport.scrollTop).toBe(bottomBefore + 298);
    scroller.setFollowBottom(true);
    scroller.mutateItem(499, item => {
      setHeight(499, 200);
      return { ...item };
    });
    await new Promise(resolve => setTimeout(resolve, 130));
    expect(scroller.getMountedGeometry(499)!.bottom).toBe(viewport.clientHeight - capH);
    expect(scroller.getInfo().atBottom).toBe(true);

    // Inserting content is not geometry stabilization: disabled following must still keep the reading position.
    const beforeInsert = viewport.scrollTop;
    expect(scroller.insertAfter(499, { id: 500, data: 500 })).toBe(true);
    expect(viewport.scrollTop).toBe(beforeInsert);
    expect(scroller.getInfo().atBottom).toBe(false);
  });

  it('tail cap: incomplete history exposes loading independently of a parked subscription', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(5000),
    });
    await scroller.openWindow({
      kind: 'message',
      anchor: 'center',
      messageId: 2500,
    }); // mid-history → noNewer=false
    expect(scroller.getInfo().noNewer).toBe(false);
    const cap = scroller.getMountedGeometry(scroller.getInfo().newestId!)!.el;
    expect(cap.classList.contains('cb-ghost')).toBe(false);
    expect(cap.offsetHeight).toBeGreaterThan(0);
  });

  it('tail loading retires after goToLatest loads the latest window', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' }); // noNewer=true → gap
    scroller.smoothScrollToMessage(100); // re-seed mid-history → noNewer=false
    await flush();
    expect(scroller.getInfo().noNewer).toBe(false);
    expect(scroller.getMountedGeometry(scroller.getInfo().newestId!)!.el.classList.contains('cb-ghost')).toBe(false);
    await scroller.goToLatest(); // Load latest through the window owner.
    await waitFor(
      () => scroller!.getInfo().noNewer,
      'scrollToBottom to reach the newest boundary',
    );
    expect(scroller.getInfo().noNewer).toBe(true);
    const cap = content.querySelector<HTMLElement>('.cb-bottom-reserve')!;
    expect(scroller.getMountedGeometry(499)!.el.classList.contains('cb-ghost')).toBe(false);
    expect(cap.offsetHeight).toBe(0);
  });

  it('tail cap: never in mounted[] — newestId is the last real item, the cap carries no data-cb-id', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    const cap = content.querySelector<HTMLElement>('.cb-bottom-reserve')!;
    expect(cap.dataset['cbId']).toBeUndefined(); // not a rendered item → no cursor corruption
    expect(scroller.getInfo().newestId).toBe(499); // cursor is the last REAL item, never the cap
  });

  it('tail cap: persists across a re-seed (unmountAll keeps it; still exactly one after a jump)', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(5000),
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(content.querySelectorAll('.cb-bottom-reserve').length).toBe(1);
    scroller.smoothScrollToMessage(100);
    await flush();
    expect(content.querySelectorAll('.cb-bottom-reserve').length).toBe(1); // reused, not duplicated
    expect(
      content.lastElementChild?.classList.contains('cb-bottom-reserve'),
    ).toBe(true);
  });

  it('tail cap: optimistic insert at the tail while noNewer stays gap (no phantom spinner under a sent message)', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' }); // noNewer=true
    scroller.insertAfter(499, { id: -1, data: -1 }); // transient inserted before the cap
    const cap = content.querySelector<HTMLElement>('.cb-bottom-reserve')!;
    expect(scroller.getMountedGeometry(499)!.el.classList.contains('cb-ghost')).toBe(false);
    expect(cap).toBe(content.lastElementChild);
    expect(
      content.lastElementChild?.classList.contains('cb-bottom-reserve'),
    ).toBe(true);
    expect(content.querySelector('[data-cb-id="-1"]')?.nextElementSibling).toBe(
      cap,
    ); // transient before the cap
  });

  it('tail cap: destroy removes it (content fully empty)', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(content.querySelector('.cb-bottom-reserve')).not.toBeNull();
    scroller.destroy();
    expect(content.querySelectorAll('.cb-tail-cap').length).toBe(0);
    expect(content.children.length).toBe(0);
  });

  // ── Viewport resize reflow: pin-on-shrink (soft keyboard), no balance/load jank ──

  it.each([true, false])(
    'resize: keyboard open/close preserves bottom with followBottom=%s',
    async (followBottom) => {
      const { hooks } = controllableHooks(); // 100px/item
      const vh = mutableVh(viewport, 600);
      scroller = createKernel<number>({
        viewport,
        content,
        hooks,
        source: fakeSource(500),
        config: { followBottom },
      });
      await scroller.openWindow({ kind: 'latest' }); // pinned to bottom with vh=600
      expect(scroller.getInfo().atBottom).toBe(true);
      const total = content.scrollHeight; // unchanged by a vh-only resize
      vh.set(300); // keyboard shrinks the layout viewport
      reflow(scroller);
      // re-pinned to the new bottom. Before the fix the old viewportObs ran balance (a no-op at bottom) but never
      // re-pinned → scrollTop stayed at scrollHeight-600 while vh became 300 → atBottom false (bottom 300px cut off).
      expect(viewport.scrollTop).toBe(total - 300);
      expect(scroller.getInfo().atBottom).toBe(true);
      vh.set(600);
      reflow(scroller);
      expect(viewport.scrollTop).toBe(total - 600);
      expect(scroller.getInfo().atBottom).toBe(true);
    },
  );

  it('resize: shrink mid-history → scrollTop anchor preserved (same line stays in view), no load/trim', async () => {
    const { hooks } = controllableHooks();
    const vh = mutableVh(viewport, 600);
    const src = fakeSource(5000);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({
      kind: 'message',
      anchor: 'center',
      messageId: 2500,
    }); // mid-history, NOT at bottom
    const stBefore = viewport.scrollTop;
    const getsBefore = src.gets();
    const newersBefore = src.newers();
    vh.set(300); // keyboard shrinks the viewport
    reflow(scroller);
    await flush();
    expect(viewport.scrollTop).toBe(stBefore); // absolute scrollTop unchanged → reading position preserved
    expect(src.gets()).toBe(getsBefore); // no loadOlder
    expect(src.newers()).toBe(newersBefore); // no loadNewer
  });

  // The pin the reflow issues writes scrollTop → fires an async scroll event after `shifting` has reset. Without the
  // suppress guard that scroll event re-arms balance and (when noNewer=false) loadNewer at the bottom — the visible
  // jitter during a keyboard shrink. Setup: scroll up so trimNewer opens the newer end (noNewer=false), sit at the
  // window bottom (atBottom true), then shrink + reflow and dispatch the pin's scroll event.
  it('resize: shrink at the bottom (noNewer=false) → suppress guard swallows the pin scroll event, no loadNewer', async () => {
    const { hooks } = controllableHooks();
    const vh = mutableVh(viewport, 600);
    const src = fakeSource(500);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' }); // m-400..m-499 pinned, noNewer=true
    viewport.scrollTop = 0; // scroll up → loadOlder + trimNewer opens the newer end
    viewport.dispatchEvent(new Event('scroll'));
    await flush();
    expect(scroller.getInfo().noNewer).toBe(false);
    // sit at the window bottom (atBottom true, noNewer false) WITHOUT dispatching a scroll event (no balance yet):
    viewport.scrollTop = content.scrollHeight - 600;
    expect(scroller.getInfo().atBottom).toBe(true);
    const newersBefore = src.newers();
    vh.set(300); // keyboard shrinks the viewport → reflow pins + arms the suppress guard
    reflow(scroller);
    viewport.dispatchEvent(new Event('scroll')); // the pin's async scroll event
    await flush();
    expect(src.newers()).toBe(newersBefore); // guard swallowed it → no balance, no loadNewer (was the jitter source)
  });

  // Grow direction (vh increases, e.g. keyboard dismissed). Only shrink was tested above; the reflow must re-pin to
  // the (unchanged) bottom when pinned, and leave scrollTop untouched mid-screen.
  it('resize: grow while pinned to bottom → re-pins to the new bottom (scrollHeight unchanged, vh up)', async () => {
    const { hooks } = controllableHooks();
    const vh = mutableVh(viewport, 600);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(500),
    });
    await scroller.openWindow({ kind: 'latest' }); // pinned, vh=600
    expect(scroller.getInfo().atBottom).toBe(true);
    const total = content.scrollHeight; // a vh-only resize does not change content height
    vh.set(800); // viewport grows
    reflow(scroller);
    expect(viewport.scrollTop).toBe(total - 800);
    expect(scroller.getInfo().atBottom).toBe(true);
  });

  it('resize: grow mid-history → scrollTop unchanged (reading position preserved), no load/trim', async () => {
    const { hooks } = controllableHooks();
    const vh = mutableVh(viewport, 600);
    const src = fakeSource(5000);
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({
      kind: 'message',
      anchor: 'center',
      messageId: 2500,
    }); // mid-history, NOT at bottom
    const stBefore = viewport.scrollTop;
    const getsBefore = src.gets();
    const newersBefore = src.newers();
    vh.set(800); // viewport grows
    reflow(scroller);
    await flush();
    expect(viewport.scrollTop).toBe(stBefore); // absolute scrollTop unchanged → reading position preserved
    expect(src.gets()).toBe(getsBefore);
    expect(src.newers()).toBe(newersBefore);
  });

  // ── Empty thread (0 data): first send mounts, then confirms by replacing the optimistic bubble ──

  it('init on an empty source → noOlder & noNewer true (pinned to bottom), nothing mounted', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(0),
    });
    await scroller.openWindow({ kind: 'latest' });
    const info = scroller.getInfo();
    expect(info.mounted).toBe(0);
    expect(info.noOlder).toBe(true);
    expect(info.noNewer).toBe(true); // empty thread reports "pinned to bottom" → first send mounts synchronously
    expect(info.oldestId).toBeNull();
    expect(info.newestId).toBeNull();
  });

  it('insertAfter into an empty window → mounts the sole entry (first message in an empty thread)', async () => {
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: fakeSource(0),
    });
    await scroller.openWindow({ kind: 'latest' });
    const ok = scroller.insertAfter(
      0,
      { id: -1, data: 7, clientMessageId: 'cid-1' },
      { optimistic: true },
    );
    expect(ok).toBe(true);
    expect(scroller.getInfo().mounted).toBe(1);
    expect(content.querySelector('[data-cb-id="-1"]')).not.toBeNull();
  });

  it('empty thread: optimistic send → confirm signal → real replaces the optimistic bubble at the bottom', async () => {
    const src = pushedSource(fakeSource(0));
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.getInfo().mounted).toBe(0);
    expect(scroller.getInfo().noNewer).toBe(true);

    // First send into the empty thread: the optimistic bubble mounts as the sole entry.
    const opt: CbItem<number> = { id: -1, data: 42, clientMessageId: 'cid-1' };
    expect(scroller.insertAfter(0, opt, { optimistic: true })).toBe(true);
    expect(scroller.getInfo().mounted).toBe(1);
    expect(content.querySelector('[data-cb-id="-1"]')).not.toBeNull();

    // Server confirm: cache the real (fresh server id, SAME clientMessageId) then deliver the WS signal.
    src.pushLive([
      { id: 0, data: 42, clientMessageId: 'cid-1', boundary: 'newest' },
    ]);
    await flush();

    // The optimistic duplicate is reconciled away; the real is the sole mounted item, pinned at the bottom, cb-confirmed.
    const info = scroller.getInfo();
    expect(info.mounted).toBe(1);
    expect(content.querySelector('[data-cb-id="-1"]')).toBeNull(); // optimistic gone
    const realEl = content.querySelector<HTMLElement>('[data-cb-id="0"]');
    expect(realEl).not.toBeNull(); // real shown
    expect(realEl?.classList.contains('cb-confirmed')).toBe(false);
    expect(info.newestId).toBe(0);
    expect(info.noNewer).toBe(true);
    expect(info.atBottom).toBe(true); // first message sits at the bottom
  });

  it('empty thread: incoming first message (receiver flow — no optimistic bubble) mounts via the init(-1) fallback', async () => {
    // Receiver-side regression for the reported bug: an empty thread (mounted === []) receives its FIRST message
    // live via SSE. Unlike the sender flow above (which pre-mounts an optimistic bubble → mounted.length === 1 when
    // the signal fires), the receiver has nothing mounted. loadNewer(true) must NOT bail on `mounted.length === 0` —
    // it must fall through to the init(-1) newest-page fallback and mount the just-cached real. Pre-fix the guard
    // returned 0 and the first message was silently dropped (empty chatbox); only the SECOND message showed, because
    // by then mounted.length > 0.
    const src = pushedSource(fakeSource(0));
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.getInfo().mounted).toBe(0);
    expect(scroller.getInfo().noNewer).toBe(true);

    // Receiver: the first message arrives live (SSE → repo cache → signal). NO optimistic bubble is mounted.
    src.pushLive([{ id: 0, data: 42, boundary: 'newest' }]);
    await flush();

    // The first incoming message MUST mount and pin to the bottom — pre-fix this stayed mounted===0.
    const info = scroller.getInfo();
    expect(info.mounted).toBe(1);
    expect(content.querySelector('[data-cb-id="0"]')).not.toBeNull();
    expect(info.newestId).toBe(0);
    expect(info.noNewer).toBe(true);
    expect(info.atBottom).toBe(true);
  });

  it('empty thread: first message arriving DURING the init-fetch window is saved + replayed (not dropped)', async () => {
    // The same guard bug also defeated the primeAndReplay race path: a signal that lands during init's fetch window
    // is saved, then replayed once init primes — but the replay routes back into loadNewer(true) on mounted===[],
    // which pre-fix bailed at the guard. One root cause, two symptoms; this test pins the second. Mirrors the
    // non-empty "signal in the init-fetch window" test, but the snapshot resolves EMPTY (a brand-new thread).
    let resolveInitFn: ((items: CbItem<number>[]) => void) | null = null;
    const base: CbSource<number> = {
      loadWindow: async () => {
        return new Promise((r) => {
          resolveInitFn = r;
        });
      },
      requestMessagesForEmptyWindow: () => NEVER,
      requestOlder: () => testDemand(async () => [], true),
      requestNewer: () => testDemand(async () => []),
      pushLive: () => {},
      destroy: () => {},
    };
    const src = pushedSource(base);
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });

    const initP = scroller.openWindow({ kind: 'latest' }); // source.loadWindow(-1) deferred → the init-fetch window (state stays 'steady')
    await flush();
    expect(resolveInitFn).not.toBeNull(); // init's initial fetch is still in flight

    // The first message (id 0) arrives during the window + its signal fires (saved by runMessageSignal's !primed arm).
    src.pushLive([{ id: 0, data: 42, boundary: 'newest' }]);

    // init resolves with the EMPTY pre-arrival snapshot (id 0 missed it).
    resolveInitFn!([]);
    resolveInitFn = null;
    await initP;
    await flush();

    // primeAndReplay fired the saved signal → loadNewer(true) on the empty window → init(-1) fallback → id 0 mounted.
    const info = scroller.getInfo();
    expect(info.mounted).toBe(1);
    expect(content.querySelector('[data-cb-id="0"]')).not.toBeNull();
    expect(info.newestId).toBe(0);
    expect(info.atBottom).toBe(true);
  });

  it('single-message thread (count=1): the sole item is marked "both" → noOlder AND noNewer set, no wasted loads, no ghost', async () => {
    // A 1-message sequence: the source emits boundary:'both' for the sole item (it is both the global oldest and newest).
    const sole: CbItem<number> = { id: 0, data: 0, boundary: 'both' };
    let olderCalls = 0;
    let newerCalls = 0;
    const src: CbSource<number> = {
      loadWindow: async () => [{ ...sole }],
      requestMessagesForEmptyWindow: () => NEVER,
      requestOlder: () =>
        testDemand(async () => {
          olderCalls++;
          return [];
        }, true),
      requestNewer: () =>
        testDemand(async () => {
          newerCalls++;
          return [];
        }),
      pushLive: () => {},
      destroy: () => {},
    };
    const { hooks } = controllableHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks,
      source: src,
    });
    await scroller.openWindow({ kind: 'latest' });
    const info = scroller.getInfo();
    expect(info.mounted).toBe(1);
    expect(info.oldestId).toBe(0);
    expect(info.newestId).toBe(0);
    // 'both' must set BOTH edges. Pre-fix, absorbBoundary's else-if matched neither 'oldest' nor 'newest' on a 'both'
    // item → noOlder stayed false → a single-message thread showed a permanent top ghost + triggered a wasted loadOlder.
    expect(info.noOlder).toBe(true);
    expect(info.noNewer).toBe(true);
    // Both edges known at init → no older fill. The lower region still owns one persistent newer waiter.
    expect(olderCalls).toBe(0);
    expect(newerCalls).toBe(1);
  });

  it('updateItemData morphs a mounted item in place (vs.update, no recreate) — object data, like ChatItemData', async () => {
    type D = {
      v: number;
    };
    let creates = 0,
      updates = 0;
    const dataMap = new Map<number, D>();
    const hooks = {
      createItem: (item: CbItem<D>, _prev: CbItem<D> | null): CbElement<D> => {
        creates++;
        dataMap.set(item.id, item.data);
        const el = document.createElement('div');
        Object.defineProperty(el, 'offsetHeight', {
          configurable: true,
          get: () => 100,
        });
        return {
          el,
          update: (n: CbItem<D>) => {
            updates++;
            dataMap.set(item.id, n.data);
          },
          predestory: () => {},
          destroy: () => {},
        };
      },
    };
    const items: CbItem<D>[] = Array.from({ length: 20 }, (_, i) => ({
      id: i,
      data: { v: i },
    }));
    items[0] = { ...items[0], boundary: 'oldest' as const };
    items[19] = { ...items[19], boundary: 'newest' as const };
    const src: CbSource<D> = {
      loadWindow: async () => items.slice(),
      requestMessagesForEmptyWindow: () => NEVER,
      requestOlder: () => testDemand(async () => [], true),
      requestNewer: () => testDemand(async () => []),
      pushLive: () => {},
      destroy: () => {},
    };
    const s = createKernel<D>({ viewport, content, hooks, source: src });
    try {
      await s.openWindow({ kind: 'latest' });
      const before = creates;
      expect(s.updateItemData(15, { v: 999 })).toBe(true);
      expect(updates).toBe(1);
      expect(creates).toBe(before); // in-place morph, NOT destroy+recreate
      expect(dataMap.get(15)).toEqual({ v: 999 });
    } finally {
      s.destroy();
    }
  });

  it('updateItemData returns false (no-op) when the id is not mounted', async () => {
    const t = trackingHooks();
    scroller = createKernel<number>({
      viewport,
      content,
      hooks: t.hooks,
      source: fakeSource(20),
    });
    await scroller.openWindow({ kind: 'latest' });
    expect(scroller.updateItemData(9999, 1)).toBe(false);
    expect(t.updateCount()).toBe(0);
  });

  it('updateItemData is album-aware: any member id (item.ids) resolves to the album item', async () => {
    type D = {
      v: number;
    };
    let updates = 0;
    const dataMap = new Map<number, D>();
    const hooks = {
      createItem: (item: CbItem<D>): CbElement<D> => {
        dataMap.set(item.id, item.data);
        const el = document.createElement('div');
        Object.defineProperty(el, 'offsetHeight', {
          configurable: true,
          get: () => 100,
        });
        return {
          el,
          update: (n: CbItem<D>) => {
            updates++;
            dataMap.set(item.id, n.data);
          },
          predestory: () => {},
          destroy: () => {},
        };
      },
    };
    const album: CbItem<D> = {
      id: 10,
      data: { v: 10 },
      ids: [10, 11, 12],
      boundary: 'both',
    };
    const src: CbSource<D> = {
      loadWindow: async () => [album],
      requestMessagesForEmptyWindow: () => NEVER,
      requestOlder: () => testDemand(async () => [], true),
      requestNewer: () => testDemand(async () => []),
      pushLive: () => {},
      destroy: () => {},
    };
    const s = createKernel<D>({ viewport, content, hooks, source: src });
    try {
      await s.openWindow({ kind: 'latest' });
      expect(s.updateItemData(11, { v: 77 })).toBe(true); // member 11 → album item (id 10)
      expect(updates).toBe(1);
      expect(dataMap.get(10)).toEqual({ v: 77 });
    } finally {
      s.destroy();
    }
  });
});
