ALTER TABLE "report_due_reminders" ADD COLUMN "report_revision" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE "report_due_reminders" AS reminder
SET "report_revision" = COALESCE((
  SELECT revision.revision FROM "report_revisions" AS revision
  WHERE revision.company_id = reminder.company_id AND revision.report_id = reminder.report_id
    AND revision.created_at <= reminder.created_at
  ORDER BY revision.revision DESC LIMIT 1
), 0)
WHERE reminder.report_revision = 0;
