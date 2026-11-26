CREATE TABLE "report_comment_history" (
	"id" uuid PRIMARY KEY NOT NULL,
	"company_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"comment_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"action" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_comment_history_action" CHECK ("report_comment_history"."action" IN ('edited','removed'))
);
--> statement-breakpoint
ALTER TABLE "report_comments" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "report_comment_company_id" ON "report_comments" USING btree ("company_id","id");--> statement-breakpoint
ALTER TABLE "report_comment_history" ADD CONSTRAINT "report_comment_history_report_fk" FOREIGN KEY ("company_id","report_id") REFERENCES "public"."expense_reports"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_comment_history" ADD CONSTRAINT "report_comment_history_comment_fk" FOREIGN KEY ("company_id","comment_id") REFERENCES "public"."report_comments"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_comment_history" ADD CONSTRAINT "report_comment_history_actor_fk" FOREIGN KEY ("company_id","actor_id") REFERENCES "public"."memberships"("company_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
