-- Discard the obsolete gap-only store. No compatibility view or data conversion
-- is provided. History classification now uses (left, right] state ranges.
-- Replace the dependent unread calculation before dropping the old table.
CREATE OR REPLACE FUNCTION public.thread_unread_count(
  s public."AccountThreadState", cleared integer, after_seq integer, through_seq integer
) RETURNS integer
LANGUAGE sql STABLE AS $$
  WITH bounds AS (
    SELECT GREATEST(after_seq, COALESCE(cleared, 0)) AS lo,
      LEAST(through_seq, COALESCE(s."messageVisibleThroughSeq", through_seq)) AS hi
  )
  SELECT CASE WHEN s.blocked OR lo >= hi THEN 0
    WHEN EXISTS (
      SELECT 1 FROM "FederationThreadHistoryRange" r
      WHERE r."threadId" = s."threadId" AND r.state = 'PENDING'
        AND r."rightInclusive"::bigint + r."messageSeqOffset" > lo
        AND r."leftExclusive"::bigint + r."messageSeqOffset" < hi
    ) THEN -1
    ELSE (SELECT count(*)::integer FROM "Message" m
      WHERE m."threadId" = s."threadId" AND m.seq > lo AND m.seq <= hi
        AND NOT m."isDeleted" AND attention_message_eligible(m, s, cleared))
    END FROM bounds;
$$;

-- Table-owned indexes, sequence and triggers are removed with the table. Avoid
-- CASCADE so unexpected dependencies fail rather than deleting unrelated objects.
DROP TABLE "FederationThreadHistoryGap";
DROP FUNCTION public.federation_history_gap_before_write();
