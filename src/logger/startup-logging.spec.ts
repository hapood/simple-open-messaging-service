import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { openRotatingDestination } from './log-rotator.js';
import { logStreamStore } from './log-stream-store.js';

const mocks = vi.hoisted(() => ({ createStream: vi.fn() }));
vi.mock('../common/startup-config.js', () => ({
  readStartupConfig: () => ({
    logging: { maxSizeBytes: 2048, retentionDays: 3, ringBufferSize: 2 },
  }),
}));
vi.mock('../common/data-directory.js', () => ({
  dataDirectory: () => '/isolated/logs',
}));
vi.mock('node:fs', () => ({
  mkdirSync: vi.fn(),
  readdirSync: () => [],
  statSync: vi.fn(),
  unlinkSync: vi.fn(),
}));
vi.mock('rotating-file-stream', () => ({ createStream: mocks.createStream }));

describe('typed startup logging configuration', () => {
  it('uses the configured rotation size and fixed data directory', () => {
    mocks.createStream.mockReturnValue(new EventEmitter());
    openRotatingDestination();
    expect(mocks.createStream).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ size: '2K', path: '/isolated/logs' }),
    );
  });

  it('uses the configured singleton ring size', () => {
    for (const msg of ['first', 'second', 'third'])
      logStreamStore.push({ level: 'info', time: 1, msg });
    expect(logStreamStore.snapshot().map((record) => record.msg)).toEqual([
      'second',
      'third',
    ]);
  });
});
