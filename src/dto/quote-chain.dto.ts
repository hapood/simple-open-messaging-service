import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min, ValidateBy } from 'class-validator';
import type {
  HistoryAnchor,
  QuoteChainRequest,
} from '../../shared/quote-chain.js';
import { MAX_QUOTE_CHAIN_TAKE } from '../message/quote-chain.js';

const maxCoordinate = 2_147_483_647;

function coordinate(value: unknown, minimum = 1): boolean {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= minimum &&
    value <= maxCoordinate
  );
}

function validAnchor(value: unknown): value is HistoryAnchor {
  if (!value || typeof value !== 'object' || !('kind' in value)) return false;
  if (value.kind === 'local') {
    return (
      'seq' in value && coordinate(value.seq) && Object.keys(value).length === 2
    );
  }
  return (
    value.kind === 'origin' &&
    'namespaceId' in value &&
    coordinate(value.namespaceId, 0) &&
    'originSeq' in value &&
    coordinate(value.originSeq) &&
    (!('localSeq' in value) || coordinate(value.localSeq)) &&
    Object.keys(value).every((key) =>
      ['kind', 'namespaceId', 'originSeq', 'localSeq'].includes(key),
    )
  );
}

export class QuoteChainRequestDto implements QuoteChainRequest {
  @ApiProperty()
  @IsInt()
  @Min(1)
  @Max(maxCoordinate)
  threadId!: number;

  @ApiProperty({
    oneOf: [
      {
        type: 'object',
        required: ['kind', 'seq'],
        properties: {
          kind: { type: 'string', enum: ['local'] },
          seq: { type: 'integer', minimum: 1 },
        },
      },
      {
        type: 'object',
        required: ['kind', 'namespaceId', 'originSeq'],
        properties: {
          kind: { type: 'string', enum: ['origin'] },
          namespaceId: { type: 'integer', minimum: 0 },
          originSeq: { type: 'integer', minimum: 1 },
          localSeq: { type: 'integer', minimum: 1 },
        },
      },
    ],
  })
  @ValidateBy({
    name: 'historyAnchor',
    validator: {
      validate: validAnchor,
      defaultMessage: () =>
        'target must specify a local seq or complete origin coordinates',
    },
  })
  target!: HistoryAnchor;

  @ApiProperty({ minimum: 1, maximum: MAX_QUOTE_CHAIN_TAKE })
  @IsInt()
  @Min(1)
  @Max(MAX_QUOTE_CHAIN_TAKE)
  take!: number;
}
