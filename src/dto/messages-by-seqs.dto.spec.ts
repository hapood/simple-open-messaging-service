import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { MessagesBySeqsDto } from './message.dto.js';

describe('MessagesBySeqsDto', () => {
  const seqs = Array.from({ length: 100 }, (_, index) => index + 1);
  function errors(values: unknown) {
    return validateSync(
      plainToInstance(MessagesBySeqsDto, { threadId: 1, seqs: values }),
    );
  }

  it('accepts up to 100 different positive local sequences', () => {
    expect(errors([101])).toEqual([]);
    expect(errors(seqs)).toEqual([]);
  });

  it('rejects missing, duplicate, oversized or invalid sequence lists', () => {
    for (const values of [
      undefined,
      null,
      1,
      [],
      [1, 1],
      [...seqs, 101],
      [0],
      [-1],
      [1.5],
      ['1'],
      [true],
      [Number.MAX_SAFE_INTEGER + 1],
    ]) {
      expect(errors(values).length).toBeGreaterThan(0);
    }
  });
});
