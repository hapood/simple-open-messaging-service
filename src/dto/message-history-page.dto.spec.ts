import 'reflect-metadata';
import { Controller, Get } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { describe, expect, it } from 'vitest';
import type { MessageHistoryItem } from '../../shared/message-history-page.js';
import {
  ApiMessageQueryPageResponse,
  MessageHistoryGapItemDto,
  MessageHistoryMessageItemDto,
  MessageResponseDto,
} from './response.dto.js';

// The documented items must stay assignable to the shared wire contract.
type DocumentedItem =
  | InstanceType<typeof MessageHistoryMessageItemDto>
  | InstanceType<typeof MessageHistoryGapItemDto>;
const wireItems: MessageHistoryItem<MessageResponseDto>[] = [] as DocumentedItem[];
void wireItems;

@Controller()
class ContractController {
  @Get('page')
  @ApiMessageQueryPageResponse()
  page() {}
}

describe('message history page OpenAPI schema', () => {
  it('documents chronological message and gap items with page-level scan evidence', async () => {
    const module = await Test.createTestingModule({
      controllers: [ContractController],
    }).compile();
    const app = module.createNestApplication(new FastifyAdapter());
    try {
      await app.init();
      const document = SwaggerModule.createDocument(
        app,
        new DocumentBuilder().build(),
      );
      const schemas = document.components!.schemas!;
      const schema = (name: string) => {
        const value = schemas[name]!;
        if ('$ref' in value) throw new Error(`${name} is a reference`);
        return value;
      };
      const page = schema('MessageQueryPageDto');
      expect(Object.keys(page.properties!)).toEqual([
        'items',
        'resolvedAnchorSeq',
        'scannedThrough',
        'hasMore',
      ]);
      expect(page.required).toEqual([
        'items',
        'resolvedAnchorSeq',
        'scannedThrough',
        'hasMore',
      ]);
      expect(page.properties!.items).toEqual({
        type: 'array',
        description: expect.any(String),
        items: {
          oneOf: [
            { $ref: '#/components/schemas/MessageHistoryMessageItemDto' },
            { $ref: '#/components/schemas/MessageHistoryGapItemDto' },
          ],
          discriminator: {
            propertyName: 'kind',
            mapping: {
              message: '#/components/schemas/MessageHistoryMessageItemDto',
              gap: '#/components/schemas/MessageHistoryGapItemDto',
            },
          },
        },
      });
      expect(schema('MessageHistoryMessageItemDto')).toMatchObject({
        required: ['kind', 'message'],
        properties: {
          kind: { type: 'string', enum: ['message'] },
          message: { $ref: '#/components/schemas/MessageResponseDto' },
        },
      });
      expect(schema('MessageHistoryGapItemDto')).toMatchObject({
        required: ['kind', 'left', 'right', 'recoverable'],
        properties: {
          kind: { type: 'string', enum: ['gap'] },
          left: { type: 'number' },
          right: { type: 'number' },
          recoverable: { type: 'boolean' },
        },
      });
      expect(
        document.paths['/page'].get!.responses['200'],
      ).toHaveProperty(
        'content.application/json.schema.allOf.1.properties.data.$ref',
        '#/components/schemas/MessageQueryPageDto',
      );
    } finally {
      await app.close();
    }
  });
});
