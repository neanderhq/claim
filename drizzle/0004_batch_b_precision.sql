ALTER TABLE "expense_lines" DROP CONSTRAINT "line_rounding";--> statement-breakpoint
ALTER TABLE "receipts" DROP CONSTRAINT "receipt_mime";--> statement-breakpoint
ALTER TABLE "expense_lines" ALTER COLUMN "rounding" SET DEFAULT 'half-even';--> statement-breakpoint
ALTER TABLE "expense_lines" ADD COLUMN "original_amount" text;--> statement-breakpoint
ALTER TABLE "expense_lines" ADD COLUMN "rate_precision" integer DEFAULT 12 NOT NULL;--> statement-breakpoint
-- Existing partial-B lines used a 10-digit rate scale. Upgrade it explicitly.
UPDATE expense_lines SET rounding='half-even',rate_scaled=rate_scaled*100;--> statement-breakpoint
ALTER TABLE "expense_lines" ADD CONSTRAINT "line_rounding" CHECK ("expense_lines"."rounding" = 'half-even');--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipt_mime" CHECK ("receipts"."mime" IN ('image/jpeg','image/png','application/pdf'));