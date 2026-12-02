import 'reflect-metadata';
import { Controller, Get } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import {
  ApiExtraModels,
  SwaggerModule,
  DocumentBuilder,
} from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger';
import { describe, expect, it } from 'vitest';
import {
  ApiStageMediaResponse,
  ApiUploadSessionResponse,
  ApiSendCompletedResponse,
  SendMessageResponseDto,
} from './message-publication.dto.js';
import { SendMessageDto } from './message.dto.js';

@Controller()
@ApiExtraModels(SendMessageDto, SendMessageResponseDto)
class ContractController {
  @Get('stage')
  @ApiStageMediaResponse()
  stage() {}

  @Get('upload')
  @ApiUploadSessionResponse()
  upload() {}

  @Get('selected')
  @ApiSendCompletedResponse()
  selected() {}
}

describe('publication OpenAPI schemas', () => {
  it('requires receipts only on published branches and requires send identity', async () => {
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
      const schemas = document.components!.schemas! as Record<
        string,
        SchemaObject
      >;
      for (const name of [
        'SendMessageResponseDto',
        'PublishedMediaResponseDto',
        'CompletedUploadSessionDto',
        'SentCompletedResponseDto',
      ]) {
        expect(schemas[name].required).toContain('message');
      }
      for (const name of [
        'StagedMediaResponseDto',
        'PendingUploadSessionDto',
        'FailedUploadSessionDto',
        'UnsentCompletedResponseDto',
      ]) {
        expect(schemas[name].properties).not.toHaveProperty('message');
      }
      expect(schemas.SendMessageDto.required).toContain('clientMessageId');
      expect(schemas.SentCompletedResponseDto.properties?.sent).toEqual({
        type: 'boolean',
        enum: [true],
      });
      expect(schemas.MessagePublicationReceiptDto.required).toEqual([
        'threadId',
        'seq',
        'clientMessageId',
      ]);
      for (const route of ['stage', 'upload', 'selected']) {
        const response = document.paths[`/${route}`].get!.responses['200'];
        expect(response).toHaveProperty(
          'content.application/json.schema.allOf.1.properties.data.oneOf',
        );
      }
    } finally {
      await app.close();
    }
  });
});
