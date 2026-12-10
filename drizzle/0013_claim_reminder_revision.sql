ALTER TABLE "report_due_reminders" ADD COLUMN "report_revision" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE "report_due_reminders" AS reminder
SET "report_revision" = COALESCE((
  SELECT revision.revision FROM "report_revisions" AS revision
  WHERE revision.company_id = reminder.company_id AND revision.report_id = reminder.report_id
    AND revision.created_at <= reminder.created_at
  ORDER BY revision.revision DESC LIMIT 1
), 0)
WHERE reminder.report_revision = 0
  -- A legacy transaction can observe a revision created after its start time.
  -- Keep the old delivery key when a legacy message might already have been submitted.
  AND NOT EXISTS (
    SELECT 1 FROM "delivery_jobs" AS job
    WHERE job.company_id = reminder.company_id
      AND job.event_key LIKE 'report-due:' || reminder.report_id || ':' || reminder.due_date || ':' || reminder.reminder_days || ':%'
      AND split_part(job.event_key, ':', 5) !~ '^r[1-9][0-9]{0,8}$'
      AND (job.status IN ('processing', 'queued', 'uncertain', 'provider_accepted')
        OR job.managed_phase IN ('unknown', 'receipted'))
  );
