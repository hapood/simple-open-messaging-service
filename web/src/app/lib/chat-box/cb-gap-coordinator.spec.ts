import { CbGapCoordinator } from './cb-gap-coordinator';

interface Msg {
  seq: number;
}

describe('CbGapCoordinator', () => {
  it('admits bottom-most when pinToBottom is true, and closest-to-viewport otherwise', () => {
    const coord = new CbGapCoordinator<Msg>((m) => m.seq);
    coord.register({
      id: 'top',
      left: 0,
      right: 20,
      kind: 'localGap',
      direction: 'older',
    });
    coord.register({
      id: 'middle',
      left: 40,
      right: 60,
      kind: 'localGap',
      direction: 'older',
    });
    coord.register({
      id: 'bottom',
      left: 80,
      right: 100,
      kind: 'serverPending',
      direction: 'newer',
    });
    coord.stageReadyPage('top', { left: 10, right: 20, messages: [{ seq: 15 }] });
    coord.stageReadyPage('middle', { left: 40, right: 50, messages: [{ seq: 45 }] });
    coord.stageReadyPage('bottom', { left: 80, right: 90, messages: [{ seq: 85 }] });

    // Not pinned to bottom: pick closest to viewport ('middle' at distance 0).
    const distMap: Record<string, number> = { top: 400, middle: 0, bottom: 300 };
    const first = coord.admitOne({
      pinToBottom: false,
      distanceToViewport: (g) => distMap[g.id],
    });
    expect(first.admitted?.id).toBe('middle');
    expect(first.filteredMessages).toEqual([{ seq: 45 }]);
    expect(first.hasMoreReady).toBe(true);

    // Pinned to bottom: pick bottom-most ('bottom') regardless of distance.
    const second = coord.admitOne({
      pinToBottom: true,
      distanceToViewport: (g) => distMap[g.id],
    });
    expect(second.admitted?.id).toBe('bottom');
    expect(second.filteredMessages).toEqual([{ seq: 85 }]);
    expect(second.hasMoreReady).toBe(true);

    const third = coord.admitOne({ pinToBottom: true });
    expect(third.admitted?.id).toBe('top');
    expect(third.hasMoreReady).toBe(false);
  });

  it('consumes and releases buffered tombs on stageReadyPage, and applies later tombs directly to staged data', () => {
    const coord = new CbGapCoordinator<Msg>((m) => m.seq);
    const gap = coord.register({
      id: 'g1',
      left: 10,
      right: 50,
      kind: 'localGap',
      direction: 'older',
    });
    coord.recordTomb(35);
    expect(gap.consumerTombs.has(35)).toBe(true);

    coord.stageReadyPage('g1', {
      left: 30,
      right: 50,
      messages: [{ seq: 35 }, { seq: 40 }, { seq: 45 }],
    });
    // Delivery keeps the original page; all tombs are applied at consumption.
    expect(gap.consumerTombs.size).toBe(1);
    expect(gap.readyPage?.messages).toEqual([{ seq: 35 }, { seq: 40 }, { seq: 45 }]);

    coord.recordTomb(45);
    expect(gap.consumerTombs.size).toBe(2);
    expect(gap.readyPage?.messages).toEqual([{ seq: 35 }, { seq: 40 }, { seq: 45 }]);

    const admitted = coord.admitOne({ pinToBottom: true });
    expect(admitted.filteredMessages).toEqual([{ seq: 40 }]);

    // Residual gap (10, 30] must NOT inherit consumerTombs from g1.
    const [residual] = coord.replace('g1', [
      {
        id: 'g2',
        left: 10,
        right: 30,
        kind: 'localGap',
        direction: 'older',
      },
    ]);
    expect(residual.consumerTombs.size).toBe(0);
  });

  it('retargets a gap from newer to older, discarding staged data while keeping buffered tombs', () => {
    const coord = new CbGapCoordinator<Msg>((m) => m.seq);
    const gap = coord.register({
      id: 'tail',
      left: 50,
      right: 100,
      kind: 'serverPending',
      direction: 'newer',
    });
    coord.stageReadyPage('tail', {
      left: 50,
      right: 70,
      messages: [{ seq: 55 }, { seq: 60 }],
    });
    expect(gap.readyPage?.messages).toHaveLength(2);

    // Force switch to older (bottom-up): staged upper-half page is cleared.
    coord.retargetDirection('tail', 'older');
    expect(gap.direction).toBe('older');
    expect(gap.readyPage).toBeNull();

    // Tombs remain buffered until the consumer is removed, protecting either direction.
    coord.recordTomb(95);
    coord.stageReadyPage('tail', {
      left: 80,
      right: 100,
      messages: [{ seq: 95 }, { seq: 100 }],
    });
    expect(gap.consumerTombs.size).toBe(1);
    expect(coord.admitOne({ pinToBottom: true }).filteredMessages).toEqual([
      { seq: 100 },
    ]);
  });

  it('clears a failed round and accepts data only after manual retry', () => {
    const coord = new CbGapCoordinator<Msg>((m) => m.seq);
    const gap = coord.register({
      id: 'g', left: -1, right: 10, kind: 'localGap', direction: 'older',
    });
    coord.recordTomb(0);
    coord.stageDirectionalPage('g', 'older', {
      left: -1, right: 10, messages: [{ seq: 0 }, { seq: 5 }],
    });
    coord.fail('g');
    expect(gap.consumerTombs.size).toBe(0);
    expect(coord.takeDirectionalPage('g', 'older')).toBeNull();
    coord.recordTomb(5);
    expect(gap.consumerTombs.size).toBe(0);
    expect(coord.stageDirectionalPage('g', 'newer', {
      left: -1, right: 10, messages: [{ seq: 5 }],
    })).toBe(false);
    expect(coord.retry('g')).toBe(true);
    coord.recordTomb(5);
    coord.stageDirectionalPage('g', 'newer', {
      left: -1, right: 10, messages: [{ seq: 5 }, { seq: 6 }],
    });
    expect(coord.takeDirectionalPage('g', 'newer')?.messages).toEqual([{ seq: 6 }]);
  });

  it('consumes a shared result once and includes only the right endpoint', () => {
    const coord = new CbGapCoordinator<Msg>((m) => m.seq);
    const gap = coord.register({
      id: 'g', left: -1, right: 10, kind: 'localGap', direction: 'older',
    });
    const page = { left: -1, right: 10, messages: [{ seq: 0 }, { seq: 5 }] };
    coord.stageDirectionalPage('g', 'older', page);
    coord.stageDirectionalPage('g', 'newer', page);
    coord.recordTomb(-1);
    coord.recordTomb(10);
    coord.recordTomb(0);
    expect([...gap.consumerTombs]).toEqual([10, 0]);
    expect(gap.olderPage).toBe(page);
    expect(coord.takeDirectionalPage('g', 'older')?.messages).toEqual([{ seq: 5 }]);
    expect(coord.takeDirectionalPage('g', 'newer')).toBeNull();
  });

  it('ignores ready pages staged for removed gaps', () => {
    const coord = new CbGapCoordinator<Msg>((m) => m.seq);
    coord.register({
      id: 'g1',
      left: 0,
      right: 10,
      kind: 'localGap',
      direction: 'older',
    });
    coord.remove('g1');
    expect(
      coord.stageReadyPage('g1', { left: 0, right: 10, messages: [{ seq: 5 }] }),
    ).toBe(false);
    expect(coord.admitOne({ pinToBottom: true }).admitted).toBeNull();
  });
});
