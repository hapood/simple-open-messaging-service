import { Module } from '@nestjs/common';
import { TurnSettingsService } from './turn-settings.service.js';

/** Shared by call credential issuance and privileged administration. */
@Module({
  providers: [TurnSettingsService],
  exports: [TurnSettingsService],
})
export class TurnSettingsModule {}
