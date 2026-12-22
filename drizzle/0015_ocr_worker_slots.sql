CREATE TABLE "ocr_worker_slots" (
	"id" integer PRIMARY KEY NOT NULL,
	"lease_token" uuid,
	"expires_at" timestamp with time zone,
	CONSTRAINT "ocr_worker_slot_id" CHECK ("ocr_worker_slots"."id" IN (1,2)),
	CONSTRAINT "ocr_worker_slot_lease" CHECK (("ocr_worker_slots"."lease_token" IS NULL) = ("ocr_worker_slots"."expires_at" IS NULL))
);
--> statement-breakpoint
INSERT INTO "ocr_worker_slots" ("id") VALUES (1),(2);
