import { Module } from '@nestjs/common';
import { AssetDownloadService } from './asset-download.service.js';

/**
 * Generic non-federation download domain: server-side fetches of external
 * resources whose bytes stage outside the CAS and land at message-send time.
 * The AssetDownload row is the durable claim point (request_key unique index);
 * the in-memory side is only the active downloader — queue, per-host/global
 * concurrency limits, coalescing and progress. Federated transfers do not use
 * this domain; they stream peer-advertised digests through saveCasFromStream.
 */
@Module({
  providers: [AssetDownloadService],
  exports: [AssetDownloadService],
})
export class AssetDownloadModule {}
