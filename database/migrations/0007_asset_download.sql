-- Server-side downloads of external resources (link cards). Each row claims one
-- normalized source fetch via the request_key unique index, tracks its staging
-- artifact, and records the completed digest. Landing into the CAS happens at
-- message-send time through the existing staged-publication path; rows for
-- fetches that never reach a send remain as audit records until a later
-- database-driven cleanup removes them.
CREATE TYPE "AssetDownloadStatus" AS ENUM (
  'PENDING',
  'DOWNLOADING',
  'STAGED',
  'LANDED',
  'FAILED'
);

CREATE TABLE "AssetDownload" (
  "id" BIGSERIAL PRIMARY KEY NOT NULL,
  "requestKey" VARCHAR(2048) NOT NULL,
  "kind" VARCHAR(32) NOT NULL,
  "sourceUrl" VARCHAR(2048) NOT NULL,
  "digest" VARCHAR(64),
  "tmpKey" UUID DEFAULT gen_random_uuid() NOT NULL,
  "bytes" BIGINT,
  "status" "AssetDownloadStatus" DEFAULT 'PENDING' NOT NULL,
  "errorReason" VARCHAR(255),
  "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "completedAt" timestamp(3) with time zone
);

CREATE UNIQUE INDEX "AssetDownload_requestKey_key" ON "AssetDownload" ("requestKey");
CREATE INDEX "AssetDownload_status_createdAt_idx" ON "AssetDownload" ("status", "createdAt");
