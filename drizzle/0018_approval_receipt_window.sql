ALTER TABLE "delivery_jobs" ADD COLUMN "approval_receipt_started_at" timestamp with time zone;
--> statement-breakpoint
-- Older reservations lack a durable start time. Give them one bounded window after upgrade.
UPDATE "delivery_jobs"
SET "approval_receipt_started_at" = now()
WHERE "event_key" LIKE 'approval:%' AND "managed_phase" IN ('unknown','receipted');
