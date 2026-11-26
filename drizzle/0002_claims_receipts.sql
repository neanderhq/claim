-- Preserve the Step 1 metadata-only receipts; never discard historical references.
ALTER TABLE receipts RENAME TO legacy_claim_receipts;
ALTER TABLE legacy_claim_receipts RENAME CONSTRAINT receipts_pkey TO legacy_claim_receipts_pkey;
--> statement-breakpoint
CREATE TABLE "expense_exception_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"company_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"type" text NOT NULL,
	"evidence" char(64) NOT NULL,
	"reason" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exception_reason" CHECK (length(trim("expense_exception_decisions"."reason"))>0)
);
--> statement-breakpoint
CREATE TABLE "expense_line_edits" (
	"id" uuid PRIMARY KEY NOT NULL,
	"company_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"values" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expense_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"company_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"merchant" text DEFAULT '' NOT NULL,
	"normalized_merchant" text DEFAULT '' NOT NULL,
	"expense_date" date,
	"category_id" uuid,
	"purpose" text DEFAULT '' NOT NULL,
	"billable" boolean DEFAULT false NOT NULL,
	"cost_center_id" uuid,
	"notes" text DEFAULT '' NOT NULL,
	"original_minor" bigint,
	"original_currency" char(3) NOT NULL,
	"original_exponent" integer NOT NULL,
	"company_minor" bigint,
	"company_currency" char(3) NOT NULL,
	"company_exponent" integer NOT NULL,
	"rate" text,
	"rate_scaled" bigint,
	"rate_date" date,
	"entered_by" text NOT NULL,
	"rounding" text DEFAULT 'half_even' NOT NULL,
	"edited_fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "line_amounts_nonnegative" CHECK ("expense_lines"."original_minor" >= 0 AND "expense_lines"."company_minor" >= 0),
	CONSTRAINT "line_rounding" CHECK ("expense_lines"."rounding" = 'half_even')
);
--> statement-breakpoint
CREATE TABLE "receipt_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"company_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"kind" text DEFAULT 'ocr' NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_token" uuid,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" jsonb,
	"last_error" text,
	"engine" text DEFAULT 'tesseract.js/7 eng' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ocr_kind" CHECK ("receipt_jobs"."kind"='ocr'),
	CONSTRAINT "ocr_attempts" CHECK ("receipt_jobs"."attempts" BETWEEN 0 AND 3),
	CONSTRAINT "ocr_status" CHECK ("receipt_jobs"."status" IN ('queued','running','ok','uncertain','failed'))
);
--> statement-breakpoint
CREATE TABLE "receipts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"company_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"filename" text NOT NULL,
	"mime" text NOT NULL,
	"size" integer NOT NULL,
	"sha256" char(64) NOT NULL,
	"original" "bytea" NOT NULL,
	"uploaded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipt_size" CHECK ("receipts"."size" BETWEEN 1 AND 10000000 AND octet_length("receipts"."original")="receipts"."size"),
	CONSTRAINT "receipt_mime" CHECK ("receipts"."mime" IN ('image/jpeg','image/png','image/heic','application/pdf'))
);
--> statement-breakpoint
CREATE TABLE "expense_reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"company_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"title" text NOT NULL,
	"currency" char(3) NOT NULL,
	"state" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_state" CHECK ("expense_reports"."state" IN ('draft','submitted','manager_review','finance_review','changes_requested','approved','exported','archived'))
);
--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "threshold_minor" bigint;--> statement-breakpoint
CREATE UNIQUE INDEX "line_company_id" ON "expense_lines" USING btree ("company_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "receipt_ocr_unique" ON "receipt_jobs" USING btree ("company_id","receipt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "receipt_company_id" ON "receipts" USING btree ("company_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "report_company_id" ON "expense_reports" USING btree ("company_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "category_company_id" ON "categories" USING btree ("company_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "cost_center_company_id" ON "cost_centers" USING btree ("company_id","id");--> statement-breakpoint
ALTER TABLE "expense_exception_decisions" ADD CONSTRAINT "expense_exception_decisions_company_id_line_id_expense_lines_company_id_id_fk" FOREIGN KEY ("company_id","line_id") REFERENCES "public"."expense_lines"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_exception_decisions" ADD CONSTRAINT "expense_exception_decisions_company_id_actor_id_memberships_company_id_id_fk" FOREIGN KEY ("company_id","actor_id") REFERENCES "public"."memberships"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_line_edits" ADD CONSTRAINT "expense_line_edits_actor_id_auth_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_line_edits" ADD CONSTRAINT "expense_line_edits_company_id_line_id_expense_lines_company_id_id_fk" FOREIGN KEY ("company_id","line_id") REFERENCES "public"."expense_lines"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_lines" ADD CONSTRAINT "expense_lines_entered_by_auth_user_id_fk" FOREIGN KEY ("entered_by") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_lines" ADD CONSTRAINT "expense_lines_company_id_report_id_expense_reports_company_id_id_fk" FOREIGN KEY ("company_id","report_id") REFERENCES "public"."expense_reports"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_lines" ADD CONSTRAINT "expense_lines_company_id_category_id_categories_company_id_id_fk" FOREIGN KEY ("company_id","category_id") REFERENCES "public"."categories"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_lines" ADD CONSTRAINT "expense_lines_company_id_cost_center_id_cost_centers_company_id_id_fk" FOREIGN KEY ("company_id","cost_center_id") REFERENCES "public"."cost_centers"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_jobs" ADD CONSTRAINT "receipt_jobs_company_id_receipt_id_receipts_company_id_id_fk" FOREIGN KEY ("company_id","receipt_id") REFERENCES "public"."receipts"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_uploaded_by_auth_user_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_company_id_line_id_expense_lines_company_id_id_fk" FOREIGN KEY ("company_id","line_id") REFERENCES "public"."expense_lines"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_reports" ADD CONSTRAINT "expense_reports_company_id_owner_id_memberships_company_id_id_fk" FOREIGN KEY ("company_id","owner_id") REFERENCES "public"."memberships"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "line_duplicate" ON "expense_lines" USING btree ("company_id","normalized_merchant","expense_date","company_minor");--> statement-breakpoint
CREATE INDEX "ocr_runnable" ON "receipt_jobs" USING btree ("status","next_at");--> statement-breakpoint
CREATE INDEX "receipt_hash" ON "receipts" USING btree ("company_id","sha256");--> statement-breakpoint
CREATE INDEX "report_owner_state" ON "expense_reports" USING btree ("company_id","owner_id","state");--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "category_threshold_nonnegative" CHECK ("categories"."threshold_minor" >= 0);