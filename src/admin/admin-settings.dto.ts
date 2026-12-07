import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsBoolean,
  IsArray,
  IsString,
  Max,
  Min,
  Matches,
  ValidateIf,
  ValidateBy,
} from 'class-validator';

const isZeroOrRange = (minimum: number, maximum: number) =>
  ValidateBy({
    name: 'isZeroOrRange',
    constraints: [minimum, maximum],
    validator: {
      validate: (value: unknown) =>
        Number.isInteger(value) &&
        (value === 0 ||
          ((value as number) >= minimum && (value as number) <= maximum)),
      defaultMessage: () =>
        `value must be 0 or an integer from ${minimum} to ${maximum}`,
    },
  });

/** Non-secret relay settings plus an optional write-only shared secret. */
export class TurnSettingsDto {
  @ApiProperty({ type: [String], example: ['stun:relay.example:3478'] })
  @IsArray()
  @IsString({ each: true })
  @Matches(/^stuns?:[^\s]+$/, { each: true })
  stunUrls!: string[];

  @ApiProperty({
    type: [String],
    example: ['turn:relay.example:3478?transport=udp'],
  })
  @IsArray()
  @IsString({ each: true })
  @Matches(/^turns?:[^\s]+$/, { each: true })
  turnUrls!: string[];

  @ApiProperty({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER, example: 3600 })
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  ttlSeconds!: number;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Omit to preserve; null clears the secret and requires empty turnUrls.',
  })
  @ValidateIf(
    (_object, value: unknown) => value !== undefined && value !== null,
  )
  @IsString()
  @Matches(/\S/, { message: 'restSecret must not be blank' })
  restSecret?: string | null;
}

export class OtpTtlDto {
  @ApiProperty({
    example: 10,
    minimum: 1,
    maximum: 1440,
    description: 'One-time-code validity window in minutes (1-1440).',
  })
  @IsInt()
  @Min(1)
  @Max(1440)
  ttlMinutes!: number;
}

export class FederationDownloadLimitsDto {
  @ApiProperty({ example: 10, minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  global!: number;

  @ApiProperty({ example: 2, minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  perPeer!: number;

  @ApiProperty({ example: false, default: false })
  @IsBoolean()
  chunkDigestEnabled!: boolean;
}

export class FederationHttpLimitsDto {
  @ApiProperty({ example: 16, minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  global!: number;

  @ApiProperty({ example: 8, minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  perPeer!: number;
}

export class FederationHistoryAccessDto {
  @ApiProperty({ example: true, default: true })
  @IsBoolean()
  enabled!: boolean;
}

export class FederationTransportDto {
  @ApiProperty({ minimum: 60, maximum: 604800, example: 21600 })
  @IsInt()
  @Min(60)
  @Max(604800)
  keyCacheTtlSec!: number;

  @ApiProperty({ minimum: 1, maximum: 120, example: 12 })
  @IsInt()
  @Min(1)
  @Max(120)
  connectTimeoutSec!: number;

  @ApiProperty({
    minimum: 1,
    maximum: 600,
    example: 30,
    description:
      'Response-header wait and response-body inactivity timeout after connection establishment, shared by ordinary and media requests.',
  })
  @IsInt()
  @Min(1)
  @Max(600)
  requestIdleTimeoutSec!: number;

  @ApiProperty({ minimum: 262144, maximum: 67108864, example: 8388608 })
  @IsInt()
  @Min(262144)
  @Max(67108864)
  mediaChunkBytes!: number;

  @ApiProperty({ minimum: 0, maximum: 20, example: 5 })
  @IsInt()
  @Min(0)
  @Max(20)
  mediaMaxChunkRetries!: number;
}

export class AdminSessionPolicyDto {
  @ApiProperty({ minimum: 1, maximum: 24, example: 12 })
  @IsInt()
  @Min(1)
  @Max(24)
  ttlHours!: number;

  @ApiProperty({
    description: '0 disables idle expiry; otherwise 15-480 minutes.',
    example: 60,
  })
  @isZeroOrRange(15, 480)
  idleMinutes!: number;
}

export class UserQuotaDefaultsDto {
  @ApiProperty({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  maxFileBytes!: number;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  dailySignalLimit!: number;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  dailyMsgLimit!: number;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  dailyRequestLimit!: number;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  dailyFileLimit!: number;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  dailyFileBytesLimit!: number;
}

export class FederationQuotaDefaultsDto {
  @ApiProperty({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  maxFileBytes!: number;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  dailyMsgLimit!: number;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  dailyRequestLimit!: number;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  dailySignalLimit!: number;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  dailyFileLimit!: number;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  dailyFileBytesLimit!: number;
}
