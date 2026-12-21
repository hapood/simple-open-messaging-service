import type { ActivityRequest, ActivityResult } from './activity-entry';
import type {
  EntryChange,
  ListEntry,
} from '../../lib/chat-box/chatbox-entry.contract';
import type { ChatboxChange } from './chatbox-change.contract';
import type { SpinnerSlot } from './chatbox-auxiliary.contract';
import type { ChatboxPaddingHeights } from './chatbox-padding';
import type { MessageInput } from '../message-cards/message-input';
import type {
  ScrollCompletion,
  ScrollGeometry,
} from './chatbox-relative-player';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { ChatboxPadding } from './chatbox-padding';
import {
  ALBUM_MAX,
  albumNeighbours,
  compactNeighbours,
  entryBoundary,
  firstMessage,
  lastMessage,
} from '../message-cards/transform-chat-entries';
import { sameDay } from '../message-cards/date-format';
import { ChatboxPendingChanges } from './chatbox-pending-changes';

// Execute the actual component pipeline without instantiating unrelated Angular
// services or composer/native adapters. TypeScript's parser keeps method bodies intact.
const source = readFileSync(
  new URL('./chatbox.component.ts', import.meta.url),
  'utf8',
);
const parsed = ts.createSourceFile(
  'component.ts',
  source,
  ts.ScriptTarget.Latest,
  true,
);
const component = parsed.statements.find(
  (node) =>
    ts.isClassDeclaration(node) && node.name?.text === 'ChatboxComponent',
);
if (!component || !ts.isClassDeclaration(component))
  throw new Error('ChatboxComponent declaration missing');
const names: ReadonlySet<string> = new Set([
  'enqueueChange',
  'finishAnimation',
  'motionGeometry',
  'scrollToBottom',
  'applyLoadedWindow',
  'checkChanges',
  'checkPadding',
  'checkTrim',
  'canRender',
  'transform',
  'commitEntries',
  'retryChecks',
  'spinnerNeighbourMatches',
  'markTrimNeeded',
  'traverseEntries',
  'captureAnchor',
  'positionGeometry',
  'paintHighlights',
] satisfies readonly (keyof PipelineMethods)[]);
const methods = component.members
  .filter(
    (member) =>
      ts.isMethodDeclaration(member) && names.has(member.name.getText(parsed)),
  )
  .map((member) => member.getText(parsed))
  .join('\n');
const compiled = ts.transpileModule(`class Pipeline { ${methods} }`, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.None,
  },
}).outputText;
type Anchor = Readonly<{ index: number; top: number }>;
type Trigger = SpinnerSlot | 'trim' | 'highlight';
interface PipelineMethods {
  enqueueChange(change: ChatboxChange): void;
  finishAnimation(): void;
  motionGeometry(): ScrollGeometry;
  scrollToBottom(done: (result: ScrollCompletion) => void): void;
  applyLoadedWindow(): void;
  checkChanges(trigger?: Trigger): void;
  checkPadding(): void;
  checkTrim(): void;
  canRender(): boolean;
  transform(trigger?: Trigger): void;
  commitEntries(
    next?: readonly ListEntry[],
    heights?: ChatboxPaddingHeights,
    previous?: ChatboxPaddingHeights,
    anchor?: Anchor,
    split?: number,
    callerPositions?: boolean,
  ): void;
  retryChecks(): void;
  spinnerNeighbourMatches(
    entries: readonly ListEntry[],
    index: number,
    cursor: number,
    direction: 'older' | 'newer',
  ): boolean;
  markTrimNeeded(): void;
  traverseEntries(
    input: readonly ListEntry[],
    unread: number | null,
    showSelf: boolean,
    geometry?: { left: WeakSet<ListEntry>; split: number },
    trimTop?: boolean,
    trimBottom?: boolean,
  ): ListEntry[];
  captureAnchor(): Anchor | undefined;
  positionGeometry(position: number): void;
  paintHighlights(
    requests: readonly Extract<ChatboxChange, { kind: 'highlight' }>[],
  ): void;
}
// The dynamic boundary is a method-only object, not a fake Angular component.
// Validate the extracted surface before attaching the independently typed fixture.
function validateMethods(value: unknown): asserts value is PipelineMethods {
  if (!value || typeof value !== 'object') throw new Error('Invalid pipeline');
  for (const name of names) {
    if (!(name in value) || typeof Reflect.get(value, name) !== 'function')
      throw new Error(`Missing extracted method: ${name}`);
  }
}
let nextId = 0;
const extracted: unknown = new Function(
  'uuid',
  'ALBUM_MAX',
  'albumNeighbours',
  'compactNeighbours',
  'entryBoundary',
  'firstMessage',
  'lastMessage',
  'sameDay',
  `${compiled}; return new Pipeline();`,
)(
  () => `new-${++nextId}`,
  ALBUM_MAX,
  albumNeighbours,
  compactNeighbours,
  entryBoundary,
  firstMessage,
  lastMessage,
  sameDay,
);

validateMethods(extracted);
const pipelineMethods = extracted;
interface FixturePlayer {
  running: boolean;
  recover?: () => void;
  travel?: (
    distance: number,
    complete: (result: ScrollCompletion) => void,
  ) => void;
  finishAnimation?: () => void;
}
interface FixtureWindowOperation {
  binding: { signal: AbortSignal };
  target: { kind: 'message'; anchor: { kind: 'local'; seq: number } };
  result?: {
    older: MessageInput[];
    newer: MessageInput[];
    hasOld: boolean;
    hasNew: boolean;
  };
  complete: (
    result: ScrollCompletion | { status: 'failed'; error: Error },
  ) => void;
}
function fixture() {
  const top = { style: { height: '0px' } };
  const bottom = { style: { height: '0px' } };
  let position = 100;
  const writes = vi.fn((value: number) => {
    position = value;
  });
  const viewport = {
    get scrollTop() {
      return position;
    },
    set scrollTop(value: number) {
      writes(value);
    },
    clientHeight: 200,
    scrollHeight: 1000,
  };
  let entries: readonly ListEntry[] = [
    {
      kind: 'gap',
      renderId: 'a',
      data: { kind: 'serverGap', left: 1, right: 2, state: 'SERVER_PENDING' },
    },
  ];
  const entrySignal = Object.assign(
    vi.fn(() => entries),
    {
      set: vi.fn((value: readonly ListEntry[]) => {
        entries = value;
      }),
    },
  );
  const children = vi.fn(() =>
    entries.map((entry, index) => ({
      dataset: { renderId: entry.renderId },
      offsetHeight: 100,
      offsetTop: 120 + index * 100 + parseInt(top.style.height),
    })),
  );
  const entriesRef = () => ({
    nativeElement: {
      get offsetTop() {
        return 120 + parseInt(top.style.height);
      },
      get children() {
        return children();
      },
    },
  });
  const selections = new Map<number, boolean>();
  const player: FixturePlayer = { recover: () => {}, running: false };
  const applied: {
    unreadSeq: number | null;
    windowOperation?: FixtureWindowOperation;
  } = {
    unreadSeq: null,
  };
  const state = {
    ...applied,
    lifecycle: { binding: { signal: new AbortController().signal } },
    interactionActive: () => true,
    initialLoading: () => false,
    rendering: false,
    scrolling: false,
    highlightAnimating: false,
    player,
    overscroll: 0,
    contentRef: () => ({ nativeElement: { style: { transform: '' } } }),
    showSelfAvatar: true,
    noNewer: false,
    selectedMessageIds: () => selections,
    sessionState: { account: () => ({ account: 'me' }) },
    userMsgTrd: (): { type: 'GROUP' } | undefined => undefined,
    source: { requestActivity: vi.fn<(request: ActivityRequest, signal: AbortSignal) => Promise<ActivityResult>>() },
    pending: new ChatboxPendingChanges(),
    padding: new ChatboxPadding(),
    trimRevision: 0,
    trimmedRevision: 0,
    entries: entrySignal,
    entriesRef,
    viewportRef: () => ({ nativeElement: viewport }),
    topPaddingRef: () => ({ nativeElement: top }),
    bottomPaddingRef: () => ({ nativeElement: bottom }),
    changeDetector: { detectChanges: vi.fn<() => void>() },
    trimRange: vi.fn<(side?: 'top' | 'bottom') => [number, number]>(() => [
      0,
      entries.length,
    ]),
    buildEntries: vi.fn<(items: readonly MessageInput[]) => ListEntry[]>(
      () => [],
    ),
    changeSchedule: { request: vi.fn() },
    paddingSchedule: { request: vi.fn() },
    trimSchedule: { request: vi.fn() },
    loadWindow: vi.fn(),
    confirmedEmpty: { set: vi.fn() },
    initializedWindow: false,
  };
  const host = Object.assign({}, pipelineMethods, state);
  // Class methods are non-enumerable; bind their descriptors, not a component cast.
  Object.defineProperties(
    host,
    Object.getOwnPropertyDescriptors(Object.getPrototypeOf(pipelineMethods)),
  );
  return { host, top, bottom, viewport, writes, children };
}

function remove(host: ReturnType<typeof fixture>['host'], id = 'missing') {
  host.pending.enqueue({
    kind: 'entry',
    change: { kind: 'remove', renderId: id },
  });
}
function spinner(
  host: ReturnType<typeof fixture>['host'],
  slot: SpinnerSlot = 'top-spinner',
) {
  host.pending.enqueue({
    kind: 'spinner',
    change: {
      kind: 'spinner-result',
      items: [],
      hasMore: false,
      request: {
        renderId: slot,
        requestId: slot,
        slot,
        cursor: 1,
        direction: slot === 'top-spinner' ? 'older' : 'newer',
      },
    },
  });
}

function message(
  seq: number,
  contentType: Extract<
    ListEntry,
    { kind: 'message' }
  >['message']['contentType'] = 'PURE_TEXT',
  account = 'peer',
): Extract<ListEntry, { kind: 'message' }> {
  return {
    kind: 'message',
    renderId: `m-${seq}`,
    message: {
      seq,
      contentType,
      content: 'hello',
      creator: { account, namespaceId: 0 },
      createdAt: 1700000000000,
      threadId: 1,
      namespaceId: 0,
      originSeq: null,
      publisherNamespaceId: 0,
      profileNamespaceId: 0,
      profileRev: 1,
      updatedAt: 1700000000000,
      isDeleted: false,
      localState: 'READY',
    },
    selections: new Map(),
    view: { isShowHead: true, isGroupStart: true, groupPosition: 'single' },
  };
}

describe('Activity admission and coverage in the same traversal', () => {
  function notify(host: ReturnType<typeof fixture>['host'], seq: number, account = 'peer') {
    host.enqueueChange({ kind: 'latest-seq', notification: { seq, author: { account, namespaceId: 0 } } });
  }
  function request(entry: import('./activity-entry').ActivityEntry): ActivityRequest {
    return { renderId: entry.renderId, requestId: `request-${entry.renderId}`, start: entry.start, end: entry.end, facts: entry.facts };
  }
  function activity(host: ReturnType<typeof fixture>['host']) {
    const row = host.entries().find((entry) => entry.kind === 'activity');
    if (!row || row.kind !== 'activity') throw new Error('Expected Activity');
    return row;
  }
  it('keeps self-only display without fabricated request fields or I/O', async () => {
    const { host } = fixture();
    host.entries.set([]);
    const updateSelf = () => host.enqueueChange({ kind: 'activity', change: {
      kind: 'self-presentation', presentation: { visible: true, status: 'normal' },
    } });
    const beforeCreation = nextId;
    updateSelf();
    host.checkChanges();
    expect(nextId - beforeCreation).toBe(1);
    const first = activity(host);
    const allocated = nextId;
    expect(first.facts).toEqual([]);
    expect(first).not.toHaveProperty('requestId');

    for (let index = 0; index < 3; index++) {
      updateSelf();
      host.checkChanges();
      const current = activity(host);
      expect(current.renderId).toBe(first.renderId);
      expect(current.facts).toBe(first.facts);
    }
    await Promise.resolve();
    expect(nextId).toBe(allocated);
    expect(host.source.requestActivity).not.toHaveBeenCalled();
    notify(host, 4);
    host.checkChanges();
    const captured = activity(host);
    expect(captured.renderId).toBe(first.renderId);
    expect(nextId - allocated).toBe(0);
    expect(captured.facts).toHaveLength(1);
    expect(request(captured).renderId).toBe(first.renderId);
    expect(request(captured).start).toBe(4);
    expect(request(captured).end).toBe(0);
    expect(request(captured).facts.map((fact) => fact.seq)).toEqual([4]);
    notify(host, 5, 'later');
    host.checkChanges();
    const current = activity(host);
    expect(request(current).requestId).toBe(request(captured).requestId);
    expect(request(current).start).toBe(request(captured).start);
    expect(request(current).end).toBe(request(captured).end);
    expect(current.facts).toBe(captured.facts);
    expect(request(current).facts).toBe(request(captured).facts);
    expect(current.pending.map((fact) => fact.seq)).toEqual([4, 5]);
  });
  it('converts a completed spinner to self-only Activity with only a display UUID', async () => {
    const { host, viewport } = fixture();
    const spinnerEntry: Extract<ListEntry, { kind: 'spinner' }> = {
      kind: 'spinner', slot: 'bottom-spinner', direction: 'newer',
      renderId: 'spinner', requestId: 'spinner-request', cursor: 0,
      activity: { pending: [], sending: new Map(), self: { visible: true, status: 'normal' } },
    };
    host.entries.set([spinnerEntry]);
    host.enqueueChange({ kind: 'spinner', change: {
      kind: 'spinner-result', request: spinnerEntry, items: [], hasMore: false,
    } });
    viewport.scrollTop = 800;
    const before = nextId;
    host.checkChanges('bottom-spinner');
    const next = activity(host);
    expect(next.renderId).not.toBe(spinnerEntry.renderId);
    expect(next.facts).toEqual([]);
    expect(next).not.toHaveProperty('requestId');
    expect(nextId - before).toBe(1);
    await Promise.resolve();
    expect(host.source.requestActivity).not.toHaveBeenCalled();
  });
  it('requires active/common admission but accepts scroll and highlight motion', () => {
    const { host } = fixture();
    host.interactionActive = () => false;
    notify(host, 2);
    host.checkChanges();
    expect(host.pending.latest).toHaveLength(1);
    host.interactionActive = () => true;
    host.scrolling = true;
    host.highlightAnimating = true;
    host.checkChanges();
    expect(activity(host).pending.map((fact) => fact.seq)).toEqual([2]);
    expect(host.pending.latest).toHaveLength(0);
  });
  it('keeps UUID and all subsequent exact author facts until covered, including reentry', () => {
    const { host } = fixture();
    host.entries.set([]);
    notify(host, 2);
    host.checkChanges();
    const first = activity(host);
    notify(host, 2, 'other');
    host.checkChanges();
    expect(activity(host).renderId).toBe(first.renderId);
    host.enqueueChange({ kind: 'activity-result', change: {
      kind: 'activity-result', request: request(first), items: [], coveredAfter: 0, hasMore: false,
    } });
    host.changeDetector.detectChanges.mockImplementationOnce(() => notify(host, 3, 'reentrant'));
    host.checkChanges();
    expect(activity(host).pending.map((fact) => fact.author.account)).toEqual(['other']);
    const next = activity(host);
    expect(next.renderId).not.toBe(first.renderId);
    expect(request(next).requestId).not.toBe(request(first).requestId);
    expect(request(next).facts.map((fact) => fact.author.account)).toEqual(['other']);
    expect(host.pending.latest.map((fact) => fact.seq)).toEqual([3]);
    host.checkChanges();
    expect(activity(host).pending.map((fact) => fact.author.account)).toEqual(['other', 'reentrant']);
    expect(activity(host).renderId).toBe(next.renderId);
    expect(request(activity(host)).requestId).toBe(request(next).requestId);
    expect(request(activity(host)).facts).toBe(request(next).facts);
  });
  it('replaces completed Activity with messages and a distinct next round only after commit', () => {
    const { host } = fixture();
    host.entries.set([message(1)]);
    host.buildEntries.mockImplementation((items) => items.flatMap((item) =>
      'seq' in item ? [{ ...message(item.seq), message: item }] : [],
    ));
    notify(host, 2);
    host.checkChanges();
    const first = activity(host);
    notify(host, 3, 'next-peer');
    host.checkChanges();
    expect(request(activity(host)).requestId).toBe(request(first).requestId);
    expect(request(activity(host)).facts).toBe(request(first).facts);
    expect(request(activity(host)).start).toBe(request(first).start);
    expect(request(activity(host)).end).toBe(request(first).end);
    const result = { kind: 'activity-result' as const, request: request(first),
      items: [message(2).message], coveredAfter: 1, hasMore: false };
    host.enqueueChange({ kind: 'activity-result', change: result });
    const applied = host.entries();
    host.changeDetector.detectChanges.mockImplementationOnce(() => { throw new Error('render failed'); });
    expect(() => host.checkChanges()).toThrow('render failed');
    expect(host.entries()).toBe(applied);
    expect(host.pending.auxiliary.has('activity')).toBe(true);
    host.checkChanges();
    expect(host.entries().filter((row) => row.kind === 'message').map((row) => row.message.seq)).toEqual([1, 2]);
    const next = activity(host);
    expect(next.renderId).not.toBe(first.renderId);
    expect(request(next).requestId).not.toBe(request(first).requestId);
    expect(request(next).start).toBe(3);
    expect(request(next).end).toBe(2);
    expect(request(next).facts).not.toBe(request(first).facts);
    expect(request(next).facts).toEqual([{ seq: 3, author: { account: 'next-peer', namespaceId: 0 } }]);
    expect(host.pending.auxiliary.has('activity')).toBe(false);
    // A late response for the completed request is selected and cleaned up,
    // but cannot replace the next round or consume any of its facts.
    host.enqueueChange({ kind: 'activity-result', change: result });
    host.checkChanges();
    expect(request(activity(host)).requestId).toBe(request(next).requestId);
    expect(activity(host).pending).toEqual(next.pending);
    expect(host.entries().filter((row) => row.kind === 'message')).toHaveLength(2);
    expect(host.pending.auxiliary.has('activity')).toBe(false);
  });
  it('retains render-reentrant facts after an empty covered completion removes the tail', () => {
    const { host } = fixture();
    host.entries.set([]);
    notify(host, 2);
    host.checkChanges();
    const first = activity(host);
    host.enqueueChange({ kind: 'activity-result', change: {
      kind: 'activity-result', request: request(first), items: [], coveredAfter: 0, hasMore: false,
    } });
    host.changeDetector.detectChanges.mockImplementationOnce(() => notify(host, 2, 'different-author'));
    host.checkChanges();
    expect(host.entries()).toEqual([]);
    expect(host.pending.latest).toEqual([{ seq: 2, author: { account: 'different-author', namespaceId: 0 } }]);
    host.checkChanges();
    expect(activity(host).renderId).not.toBe(first.renderId);
    expect(request(activity(host)).requestId).not.toBe(request(first).requestId);
    expect(request(activity(host)).facts[0].author.account).toBe('different-author');
  });
  it('replaces Activity only for hasMore, retaining facts on the new spinner', () => {
    const { host, viewport } = fixture();
    host.entries.set([message(1)]);
    notify(host, 8);
    host.checkChanges();
    const first = activity(host);
    notify(host, 9);
    host.checkChanges();
    expect(activity(host).renderId).toBe(first.renderId);
    host.enqueueChange({ kind: 'activity-result', change: {
      kind: 'activity-result', request: request(first), items: [], coveredAfter: 5, hasMore: true,
    } });
    host.checkChanges();
    const tail = host.entries().at(-1);
    expect(tail?.kind).toBe('spinner');
    expect(tail?.renderId).not.toBe(first.renderId);
    if (tail?.kind !== 'spinner') throw new Error('Expected spinner');
    expect(tail.activity?.pending.map((fact) => fact.seq)).toEqual([8, 9]);
    expect(host.entries().some((entry) => entry.kind === 'activity')).toBe(false);
    const allocated = nextId;
    host.enqueueChange({ kind: 'spinner', change: {
      kind: 'spinner-result', request: tail, items: [], hasMore: false,
    } });
    viewport.scrollTop = 800;
    host.checkChanges('bottom-spinner');
    const converted = activity(host);
    expect(converted.renderId).not.toBe(tail.renderId);
    expect(converted.renderId).not.toBe(first.renderId);
    expect(request(converted).requestId).not.toBe(tail.requestId);
    expect(request(converted).requestId).not.toBe(request(first).requestId);
    expect(converted.facts).toHaveLength(2);
    expect(request(converted).facts.map((fact) => fact.seq)).toEqual([8, 9]);
    expect(nextId - allocated).toBe(1);
  });
  it('removes exhausted Activity on hasMore false and groups avatars at group tails', () => {
    const { host } = fixture();
    host.userMsgTrd = () => ({ type: 'GROUP' });
    host.entries.set([message(1)]);
    notify(host, 2);
    host.checkChanges();
    const first = activity(host);
    const predecessor = host.entries().find((entry) => entry.kind === 'message');
    expect(predecessor?.kind === 'message' && predecessor.view.isShowHead).toBe(false);
    expect(first.view.peerContinuation).toBe(true);
    expect(first.view.mode).toBe('group');
    host.enqueueChange({ kind: 'activity-result', change: {
      kind: 'activity-result', request: request(first), items: [], coveredAfter: 1, hasMore: false,
    } });
    host.checkChanges();
    expect(host.entries().some((entry) => entry.kind === 'activity' || entry.kind === 'spinner')).toBe(false);
    const restored = host.entries().find((entry) => entry.kind === 'message');
    expect(restored?.kind === 'message' && restored.view.isShowHead).toBe(true);
  });
});

describe('single forward raw Entry traversal', () => {
  it('handles a large ordinary list without per-row recursion or UUID churn', () => {
    const { host } = fixture();
    const rows: ListEntry[] = Array.from({ length: 20000 }, (_, index) => ({
      kind: 'gap', renderId: `gap-${index}`,
      data: { kind: 'serverGap', left: index * 3, right: index * 3 + 1, state: 'SERVER_PENDING' },
    }));
    const allocated = nextId;
    const next = host.traverseEntries(rows, null, true);
    expect(next).toHaveLength(rows.length);
    expect(next.every((entry, index) => entry === rows[index])).toBe(true);
    expect(nextId).toBe(allocated);
  });
  it('retains unchanged albums, member arrays and separators without allocating UUIDs', () => {
    const { host } = fixture();
    const initial: ListEntry[] = host.traverseEntries(
      Array.from({ length: 13 }, (_, i) => message(i + 1, 'IMAGE')),
      null,
      true,
    );
    const allocated = nextId;
    const result: ListEntry[] = host.traverseEntries(initial, null, true);
    expect(nextId).toBe(allocated);
    result.forEach((row, index) => expect(row).toBe(initial[index]));
  });

  it('recursively splits local unread/date boundaries and fills only adjacent capacity', () => {
    const { host } = fixture();
    const first = message(1, 'IMAGE');
    const album: Extract<ListEntry, { kind: 'album' }> = {
      kind: 'album',
      renderId: 'album',
      messages: [
        first.message,
        ...Array.from({ length: 8 }, (_, i) => {
          const row = message(i + 2, 'IMAGE').message;
          return i >= 6 ? { ...row, createdAt: row.createdAt + 86400000 } : row;
        }),
      ],
      selections: first.selections,
      view: first.view,
    };
    const result: ListEntry[] = host.traverseEntries([album], 4, true);
    expect(
      result
        .filter((row) => row.kind === 'album')
        .map((row) => row.messages.map((item) => item.seq)),
    ).toEqual([
      [1, 2, 3],
      [4, 5, 6, 7],
      [8, 9],
    ]);
    expect(result.filter((row) => row.kind === 'date')).toHaveLength(2);
    const combined: ListEntry[] = host.traverseEntries(result, null, true);
    expect(
      combined
        .filter((row) => row.kind === 'album')
        .map((row) => row.messages.map((item) => item.seq)),
    ).toEqual([
      [1, 2, 3, 4, 5, 6],
      [8, 9],
    ]);
    expect(
      combined.find((row) => row.kind === 'message')?.renderId,
    ).toBeTruthy();
  });

  it('merges a replacement across the selected split once and retains unrelated albums', () => {
    const { host, viewport } = fixture();
    const initial: ListEntry[] = host.traverseEntries(
      [
        message(1, 'IMAGE'),
        message(2, 'IMAGE'),
        message(3),
        message(4, 'IMAGE'),
        message(5, 'IMAGE'),
        message(6, 'IMAGE'),
        message(7, 'IMAGE'),
        message(8, 'IMAGE'),
        message(9, 'IMAGE'),
        message(10, 'IMAGE'),
        message(11, 'IMAGE'),
        message(12, 'IMAGE', 'other'),
        message(13, 'IMAGE', 'other'),
      ],
      null,
      true,
    );
    host.entries.set(initial);
    const untouched = initial.at(-1);
    viewport.scrollTop = 340; // Selected text row top is 320, baseline is -20.
    host.buildEntries.mockReturnValue([message(3, 'IMAGE')]);
    host.pending.enqueue({
      kind: 'entry',
      change: {
        kind: 'replace',
        renderId: 'm-3',
        items: [],
      },
    });
    remove(host, 'unmatched');
    host.checkChanges();
    const result = host.entries();
    expect(
      result
        .filter((row) => row.kind === 'album')
        .map((row) => row.messages.map((item) => item.seq)),
    ).toEqual([
      [1, 2, 3, 4, 5, 6],
      [7, 8, 9, 10, 11],
      [12, 13],
    ]);
    expect(220 - viewport.scrollTop - host.overscroll).toBe(-20);
    expect(host.buildEntries).toHaveBeenCalledOnce();
    expect(host.pending.entries.size).toBe(0);
    host.checkChanges();
    expect(host.buildEntries).toHaveBeenCalledOnce();
    expect(result.at(-1)).toBe(untouched);
  });
  it('splits albums at capacity and unread and preserves order without identity aliases', () => {
    const { host } = fixture();
    const geometry = { left: new WeakSet(), split: 0 };
    const input = Array.from({ length: 9 }, (_, i) => message(i + 1, 'IMAGE'));
    const result = host.traverseEntries(input, 8, true, geometry);
    expect(result.map((e) => e.kind)).toEqual([
      'date',
      'album',
      'message',
      'unread',
      'album',
    ]);
    if (result[1].kind !== 'album' || result[4].kind !== 'album')
      throw new Error('Expected split albums');
    expect(result[1].messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(result[4].messages.map((m) => m.seq)).toEqual([8, 9]);
    expect(geometry.split).toBe(1);
    const again = host.traverseEntries(result, 5, true);
    expect(
      again
        .filter((e) => e.kind === 'album')
        .map((e) => e.messages.map((m) => m.seq)),
    ).toEqual([
      [1, 2, 3, 4],
      [5, 6, 7, 8, 9],
    ]);
    expect(again[0].renderId).toBe(result[0].renderId);
  });

  it('uses previous/current/lookahead for compact runs and deleted unread boundaries', () => {
    const { host } = fixture();
    const result = host.traverseEntries(
      [message(1), message(2), message(4), message(5)],
      3,
      true,
      { left: new WeakSet(), split: 0 },
    );
    const rows = result.filter((e) => e.kind === 'message');
    expect(rows.map((e) => e.view.groupPosition)).toEqual([
      'head',
      'tail',
      'head',
      'tail',
    ]);
    expect(result.findIndex((e) => e.kind === 'unread')).toBe(3);
  });

  it('merges only touching same-state gaps, never over known content', () => {
    const { host } = fixture();
    const gap = (
      left: number,
      right: number,
      state: Extract<
        ListEntry,
        { kind: 'gap' }
      >['data']['state'] = 'SERVER_PENDING',
    ): Extract<ListEntry, { kind: 'gap' }> => ({
      kind: 'gap',
      renderId: `${left}`,
      data: { kind: 'serverGap', left, right, state },
    });
    const result = host.traverseEntries(
      [
        gap(1, 2),
        gap(2, 4),
        message(5),
        gap(5, 6),
        gap(6, 7, 'SERVER_UNAVAILABLE'),
      ],
      null,
      true,
      { left: new WeakSet(), split: 0 },
    );
    expect(result.filter((e) => e.kind === 'gap').map((e) => e.data)).toEqual([
      { kind: 'serverGap', left: 1, right: 4, state: 'SERVER_PENDING' },
      { kind: 'serverGap', left: 5, right: 6, state: 'SERVER_PENDING' },
      { kind: 'serverGap', left: 6, right: 7, state: 'SERVER_UNAVAILABLE' },
    ]);
  });

  it('applies own-avatar visibility without changing identity or source messages', () => {
    const { host } = fixture();
    const own = message(1, 'PURE_TEXT', 'me');
    const rows = host.traverseEntries([own], null, false);
    expect(rows[1].renderId).toBe(own.renderId);
    if (rows[1].kind !== 'message') throw new Error('Expected message');
    expect(rows[1].view).toMatchObject({
      isSelf: true,
      isShowHead: false,
      hasAvatarColumn: false,
      isGroupStart: true,
    });
    expect(own.view.isShowHead).toBe(true);
    const continued = message(2, 'PURE_TEXT', 'me');
    const shown: ListEntry[] = host.traverseEntries(
      [own, continued],
      null,
      true,
    );
    expect(
      shown.filter((row) => row.kind === 'message').map((row) => row.view),
    ).toMatchObject([
      { isShowHead: true, hasAvatarColumn: true },
      { isShowHead: false, hasAvatarColumn: true },
    ]);
  });

  it('repairs both trimmed boundaries without using separators as source cursors', () => {
    const { host } = fixture();
    const result = host.traverseEntries(
      [message(4), message(5)],
      null,
      true,
      { left: new WeakSet(), split: 0 },
      true,
      true,
    );
    expect(result[0]).toMatchObject({
      kind: 'spinner',
      direction: 'older',
      cursor: 4,
    });
    expect(result.at(-1)).toMatchObject({
      kind: 'spinner',
      direction: 'newer',
      cursor: 5,
    });
  });
});

describe('fixed top-edge geometry', () => {
  const gap = (
    id: string,
    left: number,
  ): Extract<ListEntry, { kind: 'gap' }> => ({
    kind: 'gap',
    renderId: id,
    data: { kind: 'serverGap', left, right: left + 1, state: 'SERVER_PENDING' },
  });
  it.each(['remove', 'replace'] as const)(
    'keeps an empty %s as a zero-height split',
    (kind) => {
      const { host, viewport } = fixture();
      host.entries.set([gap('left', 1), gap('selected', 4), gap('right', 7)]);
      viewport.scrollTop = 240;
      host.pending.enqueue({
        kind: 'entry',
        change:
          kind === 'replace'
            ? { kind, renderId: 'selected', items: [] }
            : { kind, renderId: 'selected' },
      });
      host.checkChanges();
      expect(host.entries().map((e) => e.renderId)).toEqual(['left', 'right']);
      expect(viewport.scrollTop + host.overscroll).toBe(240);
      // Right starts at the captured -20px baseline; left ends there.
      expect(220 - viewport.scrollTop - host.overscroll).toBe(-20);
    },
  );
  it('positions split replacements from the captured top, not a replacement UUID', () => {
    const { host, viewport } = fixture();
    host.entries.set([gap('left', 1), gap('selected', 4), gap('right', 9)]);
    viewport.scrollTop = 240;
    host.buildEntries.mockReturnValue([gap('x', 5), gap('y', 7)]);
    host.pending.enqueue({
      kind: 'entry',
      change: { kind: 'replace', renderId: 'selected', items: [] },
    });
    host.checkChanges();
    expect(host.entries().map((e) => e.renderId)).toEqual([
      'left',
      'x',
      'y',
      'right',
    ]);
    expect(viewport.scrollTop + host.overscroll).toBe(240);
  });
  it('places a merge spanning the split at the fixed baseline', () => {
    const { host, viewport } = fixture();
    host.entries.set([gap('left', 1), gap('selected', 2), gap('right', 3)]);
    viewport.scrollTop = 240;
    remove(host);
    host.checkChanges();
    expect(host.entries()).toHaveLength(1);
    expect(viewport.scrollTop + host.overscroll).toBe(140);
    expect(120 - viewport.scrollTop - host.overscroll).toBe(-20);
  });
  it('keeps an album split at its captured top edge', () => {
    const { host, viewport } = fixture();
    const first = message(1, 'IMAGE');
    host.entries.set([
      {
        kind: 'album',
        renderId: 'selected',
        messages: [first.message, message(2, 'IMAGE').message],
        selections: new Map(),
        view: first.view,
      },
    ]);
    viewport.scrollTop = 140;
    host.pending.enqueue({ kind: 'unread', seq: 2 });
    host.checkChanges();
    expect(host.entries().filter((e) => e.kind === 'message')).toHaveLength(2);
    // The generated date is before the split, first resulting member begins at -20.
    expect(220 - viewport.scrollTop - host.overscroll).toBe(-20);
  });
  it('keeps the captured baseline when truncation removes its source item', () => {
    const { host, viewport } = fixture();
    host.entries.set([gap('left', 1), gap('selected', 4), gap('right', 7)]);
    viewport.scrollTop = 240;
    host.trimRange.mockReturnValue([2, 3]);
    host.trimRevision++;
    host.checkTrim();
    // Repaired top spinner is left of the baseline, not a fallback anchor.
    expect(viewport.scrollTop + host.overscroll).toBe(240);
  });
  it.each([-50, 950])(
    'preserves out-of-range baseline at %s using legal scroll plus residual',
    (position) => {
      const { host, viewport } = fixture();
      host.entries.set([gap('selected', 4)]);
      host.positionGeometry(position);
      const captured = host.captureAnchor();
      remove(host, 'selected');
      host.checkChanges();
      expect(viewport.scrollTop).toBe(Math.max(0, Math.min(800, position)));
      expect(viewport.scrollTop + host.overscroll).toBe(position);
      expect(120 - viewport.scrollTop - host.overscroll).toBe(captured?.top);
    },
  );
});

describe('actual Chatbox check/transform pipeline', () => {
  it('does not allocate continuation UUIDs for a terminal spinner result', () => {
    const { host } = fixture();
    host.entries.set([
      {
        kind: 'spinner',
        slot: 'top-spinner',
        direction: 'older',
        renderId: 'top-spinner',
        requestId: 'top-spinner',
        cursor: 1,
      },
    ]);
    spinner(host);
    const allocated = nextId;
    host.checkChanges('top-spinner');
    expect(host.entries()).toEqual([]);
    expect(nextId).toBe(allocated);
    expect(host.pending.auxiliary.size).toBe(0);
  });
  it('retains unread/avatar on failure and consumes only captured versions after success', () => {
    const { host } = fixture();
    host.pending.enqueue({ kind: 'unread', seq: 4 });
    host.pending.enqueue({ kind: 'avatar-preference', showSelfAvatar: false });
    host.changeDetector.detectChanges.mockImplementationOnce(() => {
      throw new Error('render failed');
    });
    expect(() => host.checkChanges()).toThrow('render failed');
    expect(host.unreadSeq).toBeNull();
    expect(host.pending.unread?.seq).toBe(4);
    host.changeDetector.detectChanges.mockImplementationOnce(() =>
      host.pending.enqueue({ kind: 'unread', seq: 8 }),
    );
    host.checkChanges();
    expect(host.unreadSeq).toBe(4);
    expect(host.showSelfAvatar).toBe(false);
    expect(host.pending.unread?.seq).toBe(8);
    expect(host.pending.avatar).toBeUndefined();
  });

  it('retains the deleted top-edge baseline even at the newest bottom', () => {
    const { host, viewport } = fixture();
    host.entries.set([message(1), message(2)]);
    host.noNewer = true;
    viewport.scrollTop = 800;
    remove(host, 'm-2');
    host.checkChanges();
    expect(
      host
        .entries()
        .filter((e) => e.kind === 'message')
        .map((e) => e.renderId),
    ).toEqual(['m-1']);
    expect(viewport.scrollTop).toBe(800);
  });
  it.each(['checkChanges', 'checkPadding', 'checkTrim'] as const)(
    '%s ignores inactive requests without consuming pending',
    (method) => {
      const { host } = fixture();
      host.interactionActive = () => false;
      remove(host);
      host.padding.request({ side: 'top', deltaPx: 20 });
      host.trimRevision++;
      const transform = vi.spyOn(host, 'transform');
      host[method]();
      expect(transform).not.toHaveBeenCalled();
      expect(host.pending.hasPending).toBe(true);
      expect(host.padding.hasPending).toBe(true);
      expect(host.trimmedRevision).toBe(0);
    },
  );

  it.each(['checkChanges', 'checkPadding', 'checkTrim'] as const)(
    '%s enters transform at most once and positions combined work once',
    (method) => {
      const { host, viewport, writes } = fixture();
      remove(host);
      host.padding.request({ side: 'top', deltaPx: 20 });
      const transform = vi.spyOn(host, 'transform');
      host[method]();
      expect(transform).toHaveBeenCalledTimes(1);
      expect(host.changeDetector.detectChanges).toHaveBeenCalledTimes(1);
      expect(writes).toHaveBeenCalledTimes(1);
      expect(viewport.scrollTop).toBe(120);
      expect(host.pending.hasPending).toBe(false);
      expect(host.padding.hasPending).toBe(false);
    },
  );

  it('applies padding alone during motion without scanning items or consuming ordinary/trim work', () => {
    const { host, children, viewport } = fixture();
    host.scrolling = true;
    remove(host);
    host.trimRevision++;
    host.padding.request({ side: 'top', deltaPx: 30 });
    host.checkTrim();
    expect(children).not.toHaveBeenCalled();
    expect(host.entries).not.toHaveBeenCalled();
    expect(host.changeDetector.detectChanges).not.toHaveBeenCalled();
    expect(viewport.scrollTop).toBe(130);
    expect(host.pending.entries.size).toBe(1);
    expect(host.trimmedRevision).toBe(0);
    host.scrolling = false;
    host.player = { recover: () => {}, running: false };
    host.checkChanges();
    expect(host.pending.entries.size).toBe(0);
  });

  it('selects directional auxiliary work using current geometry and keeps other categories', () => {
    const { host, viewport } = fixture();
    host.scrolling = true;
    remove(host);
    spinner(host);
    spinner(host, 'bottom-spinner');
    host.padding.request({ side: 'bottom', deltaPx: 40 });
    host.checkChanges('bottom-spinner'); // Not currently near bottom.
    expect(host.pending.auxiliary.size).toBe(2);
    expect(host.padding.hasPending).toBe(false);
    host.checkChanges('top-spinner');
    expect(host.pending.auxiliary.has('top-spinner')).toBe(false);
    expect(host.pending.auxiliary.has('bottom-spinner')).toBe(true);
    expect(host.pending.entries.size).toBe(1);
    expect(host.trimRange).toHaveBeenCalledWith('bottom');
    viewport.scrollTop = 700;
    host.checkChanges('bottom-spinner');
    expect(host.pending.auxiliary.size).toBe(0);
  });

  it('retains captured-prefix successors and new UUID versions from synchronous rendering', () => {
    const { host } = fixture();
    remove(host);
    host.padding.request({ side: 'top', deltaPx: 20 });
    const newer: EntryChange = { kind: 'remove', renderId: 'missing' };
    host.changeDetector.detectChanges.mockImplementationOnce(() => {
      host.padding.request({ side: 'top', deltaPx: 5 });
      host.pending.enqueue({ kind: 'entry', change: newer });
      host.checkChanges(); // Render guard rejects recursive entry.
    });
    const transform = vi.spyOn(host, 'transform');
    host.checkChanges();
    expect(transform).toHaveBeenCalledTimes(1);
    expect(host.padding.current.top).toBe(20);
    expect(host.padding.hasPending).toBe(true);
    expect(host.pending.entries.get('missing')).toBe(newer);
    host.checkChanges();
    expect(host.padding.current.top).toBe(25);
    expect(host.padding.hasPending).toBe(false);
  });

  it('rolls back combined failure without acknowledging either category', () => {
    const { host, top, viewport } = fixture();
    remove(host);
    host.padding.request({ side: 'top', deltaPx: 20 });
    host.changeDetector.detectChanges.mockImplementationOnce(() => {
      throw new Error('failed');
    });
    expect(() => host.checkChanges()).toThrow('failed');
    expect(top.style.height).toBe('0px');
    expect(viewport.scrollTop).toBe(100);
    expect(host.pending.hasPending).toBe(true);
    expect(host.padding.hasPending).toBe(true);
    expect(host.padding.current.top).toBe(0);
  });

  it('does not clear an unmounted UUID until its next eligible consumption', () => {
    const { host } = fixture();
    remove(host, 'a');
    const captured = host.pending.entries.get('a');
    host.entries.set([]); // Item destruction/window replacement is not acknowledgement.
    expect(host.pending.entries.get('a')).toBe(captured);
    host.scrolling = true;
    host.checkChanges();
    expect(host.pending.entries.get('a')).toBe(captured);
    host.scrolling = false;
    host.player = { recover: () => {}, running: false };
    host.checkChanges();
    expect(host.pending.entries.has('a')).toBe(false);
  });

  it('keeps all captured records through matching and rendering, then cleans missing UUIDs too', () => {
    const { host } = fixture();
    const replacement: EntryChange = {
      kind: 'replace',
      renderId: 'a',
      items: [],
    };
    host.pending.enqueue({ kind: 'entry', change: replacement });
    remove(host);
    host.buildEntries.mockImplementation(() => {
      expect(host.pending.entries.size).toBe(2);
      expect(host.pending.entries.get('a')).toBe(replacement);
      return [];
    });
    host.changeDetector.detectChanges.mockImplementation(() => {
      expect(host.pending.entries.size).toBe(2);
    });
    host.checkChanges();
    expect(host.buildEntries).toHaveBeenCalledOnce();
    expect(host.pending.entries.size).toBe(0);
  });

  it('boundary truncation keeps scroll-ineligible records even when their UUID is removed', () => {
    const { host } = fixture();
    host.scrolling = true;
    remove(host, 'a');
    spinner(host);
    host.trimRange.mockReturnValue([0, 0]);
    host.checkChanges('top-spinner');
    expect(host.entries()).toEqual([]);
    expect(host.pending.entries.has('a')).toBe(true);
    expect(host.pending.auxiliary.has('top-spinner')).toBe(false);
    host.scrolling = false;
    host.player = { recover: () => {}, running: false };
    host.checkChanges();
    expect(host.pending.entries.size).toBe(0);
  });

  it('preserves a same-direction replacement and unrelated queues after boundary success', () => {
    const { host } = fixture();
    spinner(host);
    spinner(host, 'bottom-spinner');
    host.pending.enqueue({ kind: 'highlight', change: { seq: 1 } });
    let replacement: ReturnType<ChatboxPendingChanges['auxiliary']['get']>;
    host.changeDetector.detectChanges.mockImplementationOnce(() => {
      expect(host.pending.auxiliary.has('top-spinner')).toBe(true);
      spinner(host);
      replacement = host.pending.auxiliary.get('top-spinner');
    });
    host.checkChanges('top-spinner');
    expect(host.pending.auxiliary.get('top-spinner')).toBe(replacement);
    expect(host.pending.auxiliary.has('bottom-spinner')).toBe(true);
    expect(host.pending.highlights).toHaveLength(0);
  });

  it('does not acknowledge boundary records when truncation/rendering fails', () => {
    const { host } = fixture();
    spinner(host);
    const captured = host.pending.auxiliary.get('top-spinner');
    host.changeDetector.detectChanges.mockImplementationOnce(() => {
      throw new Error('boundary failed');
    });
    expect(() => host.checkChanges('top-spinner')).toThrow('boundary failed');
    expect(host.pending.auxiliary.get('top-spinner')).toBe(captured);
  });

  it('captures structural maps together and cleans only their captured identities', () => {
    const { host } = fixture();
    remove(host, 'old');
    remove(host, 'replaced');
    spinner(host);
    spinner(host, 'bottom-spinner');
    const batch = host.pending.captureStructural(true, 'top-spinner');
    expect(batch.entries.size).toBe(2);
    expect(batch.auxiliary.size).toBe(1);
    expect(host.pending.entries.size).toBe(2); // Capture does not consume.
    remove(host, 'replaced');
    const replacement = host.pending.entries.get('replaced');
    remove(host, 'new');
    batch.consume();
    expect(host.pending.entries.has('old')).toBe(false);
    expect(host.pending.entries.get('replaced')).toBe(replacement);
    expect(host.pending.entries.has('new')).toBe(true);
    expect(host.pending.auxiliary.has('top-spinner')).toBe(false);
    expect(host.pending.auxiliary.has('bottom-spinner')).toBe(true);
  });

  it('activation retries all pending categories without making ordinary work a total gate', () => {
    const { host } = fixture();
    spinner(host);
    host.padding.request({ side: 'bottom', deltaPx: 10 });
    host.trimRevision++;
    expect(host.pending.ordinaryPending).toBe(false);
    host.retryChecks();
    expect(host.changeSchedule.request).toHaveBeenCalledTimes(1);
    expect(host.paddingSchedule.request).toHaveBeenCalledTimes(1);
    expect(host.trimSchedule.request).toHaveBeenCalledTimes(1);
  });
});

it('immediately checks highlights during travel without consuming ordinary work', () => {
  const { host } = fixture();
  host.scrolling = true;
  host.paintHighlights = vi.fn();
  remove(host);
  host.enqueueChange({ kind: 'highlight', change: { seq: 12 } });
  expect(host.paintHighlights).toHaveBeenCalledWith([
    { kind: 'highlight', change: { seq: 12 } },
  ]);
  expect(host.pending.highlights).toHaveLength(0);
  expect(host.pending.entries.size).toBe(1);
  expect(host.changeSchedule.request).not.toHaveBeenCalled();
});
it('retains inactive highlight and reschedules it on activation', () => {
  const { host } = fixture();
  host.paintHighlights = vi.fn();
  host.interactionActive = () => false;
  host.enqueueChange({ kind: 'highlight', change: { seq: 12 } });
  expect(host.pending.highlights).toHaveLength(1);
  host.interactionActive = () => true;
  host.retryChecks();
  host.checkChanges();
  expect(host.changeSchedule.request).not.toHaveBeenCalled();
  expect(host.pending.highlights).toHaveLength(0);
});
it('starts no-anchor content at the bottom edge; reload owns its target', () => {
  const { host, writes } = fixture();
  host.entries.set([]);
  expect(host.captureAnchor()).toBeUndefined();
  host.commitEntries([message(1)]);
  expect(writes).toHaveBeenLastCalledWith(0);
  expect(host.overscroll).toBe(-80);
  writes.mockClear();
  host.commitEntries([message(2)], undefined, undefined, undefined, 0, true);
  expect(writes).not.toHaveBeenCalled();
});
it('deactivation finishes motion and legalizes geometry without consuming pending work', () => {
  const { host, writes } = fixture();
  remove(host);
  host.player = {
    finishAnimation: vi.fn(() => host.positionGeometry(160)),
    running: false,
  };
  host.finishAnimation();
  expect(host.player.finishAnimation).toHaveBeenCalledOnce();
  expect(writes).toHaveBeenLastCalledWith(160);
  expect(host.pending.entries.size).toBe(1);
  expect(host.changeSchedule.request).not.toHaveBeenCalled();
});

it('highlight animations block boundary/item transforms but not padding', () => {
  const { host, top } = fixture();
  host.highlightAnimating = true;
  remove(host);
  spinner(host);
  host.padding.request({ side: 'top', deltaPx: 20 });
  host.checkChanges('top-spinner');
  expect(host.pending.entries.size).toBe(1);
  expect(host.pending.auxiliary.size).toBe(1);
  expect(top.style.height).toBe('20px');
});

it('uses applied latest coverage, not pending notifications, to choose animation or reload', () => {
  const { host } = fixture();
  host.noNewer = true;
  host.player = { travel: vi.fn(), running: true };
  host.loadWindow = vi.fn();
  const done = vi.fn();
  host.scrollToBottom(done);
  expect(host.player.travel).toHaveBeenCalledWith(700, done);
  expect(host.loadWindow).not.toHaveBeenCalled();
  host.noNewer = false;
  host.scrollToBottom(done);
  expect(host.loadWindow).toHaveBeenCalledWith({ kind: 'latest' }, done);
  host.noNewer = true;
  host.pending.latest.push({
    seq: 99,
    author: { account: 'peer', namespaceId: 0 },
  });
  host.scrollToBottom(done);
  expect(host.loadWindow).toHaveBeenCalledTimes(1);
  expect(host.player.travel).toHaveBeenCalledTimes(2);
});

it('initial window centers before completion without prematurely dropping residual translation', () => {
  const { host, viewport } = fixture();
  host.overscroll = -45;
  host.buildEntries.mockReturnValue([message(7)]);
  host.traverseEntries = (entries) => [...entries];
  const commit = host.commitEntries.bind(host);
  host.commitEntries = (...args) => {
    expect(host.overscroll).toBe(-45);
    commit(...args);
    expect(host.overscroll).toBe(-45);
  };
  host.confirmedEmpty = { set: vi.fn() };
  const complete = vi.fn(() => {
    expect(viewport.scrollTop + host.overscroll).toBe(20);
    expect(host.windowOperation).toBeUndefined();
  });
  host.windowOperation = {
    binding: host.lifecycle.binding,
    target: { kind: 'message', anchor: { kind: 'local', seq: 7 } },
    result: { older: [], newer: [], hasOld: false, hasNew: false },
    complete,
  };
  host.applyLoadedWindow();
  expect(complete).toHaveBeenCalledWith({ status: 'completed' });
  expect(host.initializedWindow).toBe(true);
});
