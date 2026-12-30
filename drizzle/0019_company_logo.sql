ALTER TABLE "companies" ADD COLUMN "logo" "bytea";--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "logo_version" text;--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "company_logo_complete" CHECK (("companies"."logo" IS NULL) = ("companies"."logo_version" IS NULL) AND octet_length("companies"."logo") <= 614400);