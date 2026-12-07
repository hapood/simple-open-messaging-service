import { describe, expect, it, vi } from 'vitest';
import type { Database } from '../database/database.service.js';
import {
  loadEdgeConfig,
  loadLastKnownGoodEdgeConfig,
  loadPendingEdgeApply,
} from './edge-config.store.js';
import { createDefaultEdgeConfig } from './edge-config.types.js';

function database(value: unknown): Database {
  return {
    query: {
      systemSetting: {
        findFirst: vi.fn().mockResolvedValue({ value: JSON.stringify(value) }),
      },
    },
  } as unknown as Database;
}

const now = 1_800_000_000_000;
const config = createDefaultEdgeConfig(now);
const pending = {
  applyId: 'apply',
  config,
  previousConfig: config,
  createdAt: now,
  deadlineAt: now + 120_000,
};

describe('edge timestamp storage boundary', () => {
  it.each([loadEdgeConfig, loadLastKnownGoodEdgeConfig])(
    'reads numeric and legacy config timestamps',
    async (load) => {
      expect(await load(database(config))).toEqual(config);
      expect(
        await load(
          database({ ...config, updatedAt: new Date(now).toISOString() }),
        ),
      ).toEqual(config);
    },
  );

  it('preserves numeric pending timestamps exactly', async () => {
    expect(await loadPendingEdgeApply(database(pending))).toEqual(pending);
  });

  it.each([
    undefined,
    null,
    '',
    'tomorrow',
    '1800000000000',
    '2026-01-01',
    1.5,
    9e15,
  ])(
    'rejects corrupt timestamps rather than inventing replacements (%j)',
    async (invalid) => {
      for (const load of [loadEdgeConfig, loadLastKnownGoodEdgeConfig]) {
        await expect(
          load(database({ ...config, updatedAt: invalid })),
        ).rejects.toThrow('Invalid stored edge timestamp');
      }
      for (const field of ['createdAt', 'deadlineAt']) {
        await expect(
          loadPendingEdgeApply(database({ ...pending, [field]: invalid })),
        ).rejects.toThrow('Invalid stored edge timestamp');
      }
      for (const field of ['config', 'previousConfig']) {
        await expect(
          loadPendingEdgeApply(
            database({
              ...pending,
              [field]: { ...config, updatedAt: invalid },
            }),
          ),
        ).rejects.toThrow('Invalid stored edge timestamp');
      }
    },
  );
});
