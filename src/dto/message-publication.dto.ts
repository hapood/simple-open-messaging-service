import { applyDecorators, type Type } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from '@nestjs/swagger';
import { ApiResult } from '../common/api-result.js';
import type {
  MessagePublicationReceipt,
  SendMessageResponse,
} from '../../shared/message-publication.js';

export class MessagePublicationReceiptDto implements MessagePublicationReceipt {
  @ApiProperty({ minimum: 1 })
  threadId!: number;

  @ApiProperty({
    minimum: 1,
    description:
      'Committed local message sequence, not a remote delivery acknowledgement.',
  })
  seq!: number;

  @ApiProperty({ format: 'uuid' })
  clientMessageId!: string;
}

export class SendMessageResponseDto implements SendMessageResponse {
  @ApiProperty({ type: MessagePublicationReceiptDto })
  message!: MessagePublicationReceiptDto;
}

export class StagedMediaResponseDto {
  @ApiProperty({ enum: ['STAGED'] })
  status!: 'STAGED';

  @ApiProperty({ format: 'uuid' })
  clientMessageId!: string;
}

export class PublishedMediaResponseDto extends SendMessageResponseDto {
  @ApiProperty({ enum: ['PUBLISHED'] })
  status!: 'PUBLISHED';

  @ApiProperty({ format: 'uuid' })
  clientMessageId!: string;
}

export class UnsentCompletedResponseDto {
  @ApiProperty({ format: 'uuid' })
  clientMessageId!: string;

  @ApiProperty({ enum: [false] })
  sent!: false;

  @ApiProperty({ enum: [0] })
  completed!: 0;
}

export class SentCompletedResponseDto extends SendMessageResponseDto {
  @ApiProperty({ format: 'uuid' })
  clientMessageId!: string;

  @ApiProperty({ enum: [true] })
  sent!: true;

  @ApiProperty({ minimum: 1 })
  completed!: number;
}

export class UploadSessionFieldsDto {
  @ApiProperty()
  id!: string;
  @ApiProperty({ format: 'uuid' })
  partId!: string;
  @ApiProperty()
  position!: number;
  @ApiProperty()
  originalName!: string;
  @ApiProperty()
  mimeType!: string;
  @ApiProperty()
  totalBytes!: number;
  @ApiProperty({ type: Number, nullable: true })
  offset!: number | null;
  @ApiProperty()
  chunkSize!: number;
  @ApiPropertyOptional()
  errorReason?: string;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      'File result; ready bytes alone do not imply message publication.',
  })
  result?: object;
}

export class PendingUploadSessionDto extends UploadSessionFieldsDto {
  @ApiProperty({ enum: ['PENDING'] })
  status!: 'PENDING';
  @ApiProperty({ enum: ['UPLOADING', 'COMPLETING'] })
  phase!: 'UPLOADING' | 'COMPLETING';
}

export class FailedUploadSessionDto extends UploadSessionFieldsDto {
  @ApiProperty({ enum: ['FAILED'] })
  status!: 'FAILED';
}

export class CompletedUploadSessionDto extends UploadSessionFieldsDto {
  @ApiProperty({ enum: ['COMPLETED'] })
  status!: 'COMPLETED';
  @ApiProperty({ type: MessagePublicationReceiptDto })
  message!: MessagePublicationReceiptDto;
}

function publicationUnionResponse(
  models: Type<unknown>[],
  statusValues?: string[],
) {
  return applyDecorators(
    ApiExtraModels(ApiResult, MessagePublicationReceiptDto, ...models),
    ApiOkResponse({
      schema: {
        allOf: [
          { $ref: getSchemaPath(ApiResult) },
          {
            properties: {
              data: {
                oneOf: models.map((model) => ({ $ref: getSchemaPath(model) })),
                ...(statusValues
                  ? {
                      discriminator: {
                        propertyName: 'status',
                        mapping: Object.fromEntries(
                          models.map((model, index) => [
                            statusValues[index],
                            getSchemaPath(model),
                          ]),
                        ),
                      },
                    }
                  : {}),
              },
            },
          },
        ],
      },
    }),
  );
}

export const ApiStageMediaResponse = () =>
  publicationUnionResponse(
    [StagedMediaResponseDto, PublishedMediaResponseDto],
    ['STAGED', 'PUBLISHED'],
  );
// OpenAPI discriminators are string-valued; boolean sent is distinguished by singleton enums.
export const ApiSendCompletedResponse = () =>
  publicationUnionResponse([
    UnsentCompletedResponseDto,
    SentCompletedResponseDto,
  ]);
export const ApiUploadSessionResponse = () =>
  publicationUnionResponse(
    [
      PendingUploadSessionDto,
      FailedUploadSessionDto,
      CompletedUploadSessionDto,
    ],
    ['PENDING', 'FAILED', 'COMPLETED'],
  );
