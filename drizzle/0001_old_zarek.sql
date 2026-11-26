CREATE TABLE "delivery_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"job_id" uuid NOT NULL,
	"status" text NOT NULL,
	"detail" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "delivery_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"company_id" uuid,
	"event_key" text NOT NULL,
	"payload" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"provider_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_jobs_event_key_unique" UNIQUE("event_key"),
	CONSTRAINT "delivery_attempt_bounds" CHECK ("delivery_jobs"."attempts" BETWEEN 0 AND 5),
	CONSTRAINT "delivery_status" CHECK ("delivery_jobs"."status" IN ('pending','processing','retry','not_configured','disabled','qa_blocked','provider_accepted','uncertain','failed','cancelled'))
);
--> statement-breakpoint
ALTER TABLE "delivery_attempts" ADD CONSTRAINT "delivery_attempts_job_id_delivery_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."delivery_jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_jobs" ADD CONSTRAINT "delivery_jobs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX delivery_jobs_due ON delivery_jobs(status,next_at,created_at);
--> statement-breakpoint
-- Preserve encrypted pending legacy messages. An interrupted SMTP claim is uncertain.
INSERT INTO delivery_jobs(id,company_id,event_key,payload,status,attempts,next_at,last_error,created_at)
SELECT id,company_id,'legacy:'||id,encrypted_message,
 CASE WHEN leased_until IS NOT NULL THEN 'uncertain' WHEN attempts>=5 THEN 'failed' ELSE 'pending' END,
 least(attempts,5),available_at,CASE WHEN leased_until IS NOT NULL THEN 'Legacy SMTP outcome unknown; reconcile before resend' ELSE last_error END,created_at
FROM email_outbox WHERE sent_at IS NULL ON CONFLICT(event_key) DO NOTHING;
