import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';
import type { QuoteOrigin } from '../message/quote-origin-events.service.js';

export class QuoteOriginQueryDto implements QuoteOrigin {
  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  threadId!: number;

  @ApiProperty({ description: 'Remote publisher namespace' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  namespaceId!: number;

  @ApiProperty()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  originSeq!: number;
}
