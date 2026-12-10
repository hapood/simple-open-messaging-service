-- Publisher history classification uses (left, right] throughout. Zero is a
-- cursor, not a message. No historical gap rows are converted into this table.
CREATE TABLE "FederationThreadHistoryRange" (
  id bigserial PRIMARY KEY,
  "threadId" integer NOT NULL,
  "namespaceId" integer NOT NULL,
  "leftExclusive" integer NOT NULL,
  "rightInclusive" integer NOT NULL,
  state text NOT NULL,
  "messageSeqOffset" integer NOT NULL DEFAULT 0,
  "createdAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  "updatedAt" timestamp(3) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
  CONSTRAINT "FederationThreadHistoryRange_interval_check" CHECK (
    "leftExclusive" >= 0 AND "rightInclusive" > "leftExclusive"
    AND "messageSeqOffset" >= 0
  ),
  CONSTRAINT "FederationThreadHistoryRange_state_check"
    CHECK (state IN ('COVERED', 'PENDING', 'UNAVAILABLE')),
  CONSTRAINT "FederationThreadHistoryRange_threadId_fkey"
    FOREIGN KEY ("threadId") REFERENCES "MessageThread"(id) ON DELETE CASCADE,
  CONSTRAINT "FederationThreadHistoryRange_namespaceId_fkey"
    FOREIGN KEY ("namespaceId") REFERENCES "IdentityNamespace"(id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "FederationThreadHistoryRange_left_key"
  ON "FederationThreadHistoryRange" ("threadId", "namespaceId", "leftExclusive");
CREATE INDEX "FederationThreadHistoryRange_pending_idx"
  ON "FederationThreadHistoryRange" ("threadId", "namespaceId", "rightInclusive")
  WHERE state = 'PENDING';

CREATE FUNCTION public.federation_history_range_before_write() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "MessageThread" t WHERE t.id = NEW."threadId"
      AND t.type = 'GROUP' AND t."authorityNamespaceId" = 0
  ) THEN
    RAISE EXCEPTION 'local-authority group threads cannot maintain reverse history ranges';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "FederationThreadHistoryRange_direction_check"
  BEFORE INSERT OR UPDATE ON "FederationThreadHistoryRange"
  FOR EACH ROW EXECUTE FUNCTION public.federation_history_range_before_write();
CREATE TRIGGER unread_history_range_coverage
  BEFORE INSERT OR UPDATE OR DELETE ON "FederationThreadHistoryRange"
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_thread_unread();
