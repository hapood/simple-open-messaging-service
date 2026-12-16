-- Existing installations must clear conversation data before this migration.
-- Synchronization versions and display order are independent coordinates.
ALTER TABLE "AccountThreadState" ADD COLUMN "threadOrderId" integer NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.thread_feed_before_write() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE c integer; reorder boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."accountId" <> OLD."accountId" OR NEW."threadId" <> OLD."threadId") THEN
    RAISE EXCEPTION 'attention owner and thread are immutable';
  END IF;
  -- Capture independent changes before block-derived unread reconciliation.
  reorder := TG_OP = 'INSERT' OR NEW."threadFeedId" = 0
    OR NEW.alias IS DISTINCT FROM OLD.alias
    OR NEW."previewSeqs" IS DISTINCT FROM OLD."previewSeqs"
    OR NEW."previewDeletedSeqs" IS DISTINCT FROM OLD."previewDeletedSeqs"
    OR NEW."unreadCount" IS DISTINCT FROM OLD."unreadCount"
    OR NEW."lastReadSeq" IS DISTINCT FROM OLD."lastReadSeq"
    OR NEW."announcementReadFeedId" IS DISTINCT FROM OLD."announcementReadFeedId"
    OR NEW."messageEndSeq" IS DISTINCT FROM OLD."messageEndSeq"
    OR NEW."joinRequestEndFeedId" IS DISTINCT FROM OLD."joinRequestEndFeedId"
    OR NEW."groupInviteEndFeedId" IS DISTINCT FROM OLD."groupInviteEndFeedId"
    OR NEW."joinRequestReadFeedId" IS DISTINCT FROM OLD."joinRequestReadFeedId"
    OR NEW."threadProfileRev" IS DISTINCT FROM OLD."threadProfileRev"
    OR NEW.role IS DISTINCT FROM OLD.role;
  IF TG_OP = 'UPDATE' AND (NEW.blocked IS DISTINCT FROM OLD.blocked
      OR NEW."messageVisibleThroughSeq" IS DISTINCT FROM OLD."messageVisibleThroughSeq") THEN
    SELECT "clearedSeq" INTO c FROM "MessageThread" WHERE id = NEW."threadId" FOR NO KEY UPDATE;
    NEW."unreadCount" := thread_unread_count(NEW, c, NEW."lastReadSeq", NEW."messageEndSeq");
    SELECT "unreadRevision" INTO NEW."unreadRevision" FROM "MessageThread" WHERE id = NEW."threadId";
  END IF;
  IF reorder
    OR NEW."unreadCount" IS DISTINCT FROM OLD."unreadCount"
    OR NEW.blocked IS DISTINCT FROM OLD.blocked
    OR NEW.muted IS DISTINCT FROM OLD.muted
    OR NEW.pinned IS DISTINCT FROM OLD.pinned
    OR NEW."pinnedAt" IS DISTINCT FROM OLD."pinnedAt" THEN
    UPDATE "Account" SET "updatedAt" = CURRENT_TIMESTAMP, "threadFeedEndId" = "threadFeedEndId" + 1
      WHERE id = NEW."accountId" RETURNING "threadFeedEndId" INTO NEW."threadFeedId";
    IF reorder THEN NEW."threadOrderId" := NEW."threadFeedId"; END IF;
  END IF;
  RETURN NEW;
END;
$$;
