-- Revisions fence interval arithmetic against reverse membership and coverage changes.
ALTER TABLE "MessageThread" ADD COLUMN "unreadRevision" integer NOT NULL DEFAULT 1;
ALTER TABLE "AccountThreadState" ADD COLUMN "unreadRevision" integer NOT NULL DEFAULT 0;
ALTER TABLE "MessageThread" ADD CONSTRAINT "MessageThread_unreadRevision_check" CHECK ("unreadRevision" >= 1);
ALTER TABLE "AccountThreadState" ADD CONSTRAINT "AccountThreadState_unreadRevision_check" CHECK ("unreadRevision" >= 0);
-- Integer exhaustion fails the source transaction; revisions must never wrap or
-- reset while an account checkpoint can still reference the previous generation.

CREATE FUNCTION public.invalidate_thread_unread() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE tid integer;
BEGIN
  IF TG_OP = 'DELETE' THEN tid := OLD."threadId"; ELSE tid := NEW."threadId"; END IF;
  IF TG_TABLE_NAME = 'Message' AND TG_OP = 'UPDATE' THEN
    IF NEW."isDeleted" IS NOT DISTINCT FROM OLD."isDeleted"
      AND NEW."creatorAccount" IS NOT DISTINCT FROM OLD."creatorAccount"
      AND NEW."profileNamespaceId" IS NOT DISTINCT FROM OLD."profileNamespaceId" THEN
      RETURN NEW;
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'Message' AND TG_OP = 'INSERT' THEN
    -- Pure appends can be counted by published interval. Reverse insertions cannot.
    IF NOT EXISTS (SELECT 1 FROM "Message" WHERE "threadId" = tid AND seq >= NEW.seq)
      AND NOT EXISTS (SELECT 1 FROM "AccountThreadState" WHERE "threadId" = tid AND "messageEndSeq" >= NEW.seq) THEN
      RETURN NEW;
    END IF;
  END IF;
  UPDATE "MessageThread" SET "unreadRevision" = "unreadRevision" + 1 WHERE id = tid;
  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$;
CREATE TRIGGER unread_message_membership BEFORE INSERT OR DELETE OR UPDATE OF "isDeleted", "creatorAccount", "profileNamespaceId" ON "Message"
FOR EACH ROW EXECUTE FUNCTION public.invalidate_thread_unread();
CREATE TRIGGER unread_history_coverage BEFORE INSERT OR UPDATE OR DELETE ON "FederationThreadHistoryGap"
FOR EACH ROW EXECUTE FUNCTION public.invalidate_thread_unread();

-- Counts are recomputed from live membership, never from deletion-event deltas.
ALTER TABLE "AccountThreadState" DROP CONSTRAINT "AccountThreadState_unreadCount_check";
ALTER TABLE "AccountThreadState" ADD CONSTRAINT "AccountThreadState_unreadCount_check" CHECK ("unreadCount" >= -1);

CREATE OR REPLACE FUNCTION public.thread_unread_count(s public."AccountThreadState", cleared integer, after_seq integer, through_seq integer) RETURNS integer
LANGUAGE sql STABLE AS $$
  WITH bounds AS (
    SELECT GREATEST(after_seq, COALESCE(cleared, 0)) AS lo,
      LEAST(through_seq, COALESCE(s."messageVisibleThroughSeq", through_seq)) AS hi
  )
  SELECT CASE WHEN s.blocked OR lo >= hi THEN 0
    WHEN EXISTS (
      SELECT 1 FROM "FederationThreadHistoryGap" g
      WHERE g."threadId" = s."threadId" AND g.recoverable
        AND g."endSeq"::bigint + g."messageSeqOffset" > lo
        AND g."startSeq"::bigint + g."messageSeqOffset" <= hi
    ) THEN -1
    ELSE (SELECT count(*)::integer FROM "Message" m
      WHERE m."threadId" = s."threadId" AND m.seq > lo AND m.seq <= hi
        AND NOT m."isDeleted" AND attention_message_eligible(m, s, cleared))
    END FROM bounds;
$$;
-- Namespace inactivity does not prove history coverage. Recoverable gaps remain
-- unknown until explicitly reconciled or marked terminal, including retired sources.

CREATE OR REPLACE FUNCTION public.thread_feed_before_write() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE c integer;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."accountId" <> OLD."accountId" OR NEW."threadId" <> OLD."threadId") THEN
    RAISE EXCEPTION 'attention owner and thread are immutable';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.blocked IS DISTINCT FROM OLD.blocked
      OR NEW."messageVisibleThroughSeq" IS DISTINCT FROM OLD."messageVisibleThroughSeq") THEN
    SELECT "clearedSeq" INTO c FROM "MessageThread" WHERE id = NEW."threadId" FOR NO KEY UPDATE;
    NEW."unreadCount" := thread_unread_count(NEW, c, NEW."lastReadSeq", NEW."messageEndSeq");
    SELECT "unreadRevision" INTO NEW."unreadRevision" FROM "MessageThread" WHERE id = NEW."threadId";
  END IF;
  IF TG_OP = 'INSERT' OR NEW."threadFeedId" = 0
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
    OR NEW.blocked IS DISTINCT FROM OLD.blocked
    OR NEW.role IS DISTINCT FROM OLD.role THEN
    UPDATE "Account" SET "updatedAt" = CURRENT_TIMESTAMP, "threadFeedEndId" = "threadFeedEndId" + 1
      WHERE id = NEW."accountId" RETURNING "threadFeedEndId" INTO NEW."threadFeedId";
  END IF;
  RETURN NEW;
END;
$$;
ALTER TABLE "AccountThreadState" DROP COLUMN "lastMentionSeq";

CREATE OR REPLACE FUNCTION public.attention_history_after_write() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE s "AccountThreadState";
BEGIN
  IF NEW."clearedSeq" IS NOT DISTINCT FROM OLD."clearedSeq" THEN RETURN NULL; END IF;
  FOR s IN SELECT * FROM "AccountThreadState" WHERE "threadId" = NEW.id ORDER BY "accountId" FOR NO KEY UPDATE LOOP
    UPDATE "AccountThreadState" SET "updatedAt" = CURRENT_TIMESTAMP,
      "unreadCount" = thread_unread_count(s, NEW."clearedSeq", s."lastReadSeq", s."messageEndSeq"),
      "unreadRevision" = NEW."unreadRevision"
    WHERE id = s.id;
  END LOOP;
  RETURN NULL;
END;
$$;
