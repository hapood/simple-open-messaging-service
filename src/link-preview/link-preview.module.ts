import { Module } from '@nestjs/common';
import { SafeFetchService } from './safe-fetch.service.js';
import { OpenGraphService } from './open-graph.service.js';
import { LinkPreviewService } from './link-preview.service.js';
import { LinkPreviewController } from './link-preview.controller.js';
import { UploadModule } from '../upload/upload.module.js';
import { AssetDownloadModule } from '../asset-download/asset-download.module.js';

/**
 * Web link card (OpenGraph preview) feature. The SSRF-safe fetch + OG parser create short-lived
 * in-memory generations whose optional artwork is staged outside the CAS (AssetDownload rows) and
 * landed at send time. LinkPreviewService is exported for LINK send consumption and temporary
 * preview-asset authorization.
 */
@Module({
  // LinkPreviewService stages card assets through UploadService and coordinates
  // physical downloads through AssetDownloadModule. With the staged send promotion
  // split into ResumableUploadModule, UploadModule no longer imports MessageModule
  // and this is a plain downward import.
  imports: [UploadModule, AssetDownloadModule],
  controllers: [LinkPreviewController],
  providers: [SafeFetchService, OpenGraphService, LinkPreviewService],
  exports: [LinkPreviewService],
})
export class LinkPreviewModule {}
