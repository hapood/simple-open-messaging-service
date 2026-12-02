import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import type {
  EdgeBootstrapAccess,
  EdgeDnsProvider,
  EdgeMode,
  EdgeTlsMode,
} from '../edge/edge-config.types.js';

export class BindDeploymentIdentityDto {
  @IsString()
  @IsNotEmpty()
  domain!: string;

  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

export class EdgeTlsConfigDto {
  @IsIn(['internal', 'acme-http', 'acme-dns'])
  mode!: EdgeTlsMode;

  @IsOptional()
  @IsString()
  acmeEmail?: string | null;

  @IsOptional()
  @IsIn(['cloudflare', 'alidns', 'dnspod', 'route53', 'duckdns'])
  dnsProvider?: EdgeDnsProvider | null;
}

export class EdgeConfigInputDto {
  @IsIn(['bootstrap', 'standard', 'single-port', 'behind-proxy'])
  mode!: EdgeMode;

  @IsOptional()
  @IsString()
  webDomain?: string | null;

  @IsOptional()
  @IsString()
  lanDomain?: string | null;

  @IsInt()
  @Min(1)
  @Max(65535)
  httpsPort!: number;

  @ValidateNested()
  @Type(() => EdgeTlsConfigDto)
  tls!: EdgeTlsConfigDto;

  @IsBoolean()
  clientCerts!: boolean;

  @IsOptional()
  @IsBoolean()
  adminLanOnly?: boolean;

  @IsInt()
  @Min(1)
  @Max(65535)
  bootstrapPort!: number;

  @IsIn(['all', 'loopback'])
  bootstrapAccess!: EdgeBootstrapAccess;
}

export class EdgeDnsCredentialsInputDto {
  @IsIn(['cloudflare', 'alidns', 'dnspod', 'route53', 'duckdns'])
  provider!: EdgeDnsProvider;

  @IsObject()
  values!: Record<string, string>;
}

export class ApplyEdgeConfigDto {
  @ValidateNested()
  @Type(() => EdgeConfigInputDto)
  config!: EdgeConfigInputDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => EdgeDnsCredentialsInputDto)
  dnsCredentials?: EdgeDnsCredentialsInputDto | null;
}

export class ConfirmEdgeApplyDto {
  @IsString()
  @IsNotEmpty()
  applyId!: string;

  @IsString()
  @IsNotEmpty()
  confirmToken!: string;
}
