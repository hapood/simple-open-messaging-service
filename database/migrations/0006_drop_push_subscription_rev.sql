-- Push registrations are now a passive per-session store: the client is the
-- source of truth and reconciles through the HELLO handshake, so the server no
-- longer tracks a subscription generation or clears registrations on delivery
-- failure. Drop the now-unused revision counter.
ALTER TABLE "SessionToken" DROP COLUMN "pushSubscriptionRev";
