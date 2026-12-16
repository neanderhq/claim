-- Comment writers touch report_comments before delivery_jobs. Drain both before
-- taking the snapshot, including transactions that already claimed job row locks.
LOCK TABLE report_comments IN EXCLUSIVE MODE;
--> statement-breakpoint
LOCK TABLE delivery_jobs IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
ALTER TABLE delivery_jobs ADD COLUMN comment_notice_receipt_only boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE TABLE comment_notice_coverage (
  job_id uuid NOT NULL,
  comment_id uuid NOT NULL,
  CONSTRAINT comment_notice_coverage_job_id_comment_id_pk PRIMARY KEY (job_id, comment_id),
  CONSTRAINT comment_notice_coverage_job_id_delivery_jobs_id_fk
    FOREIGN KEY (job_id) REFERENCES delivery_jobs(id) ON DELETE CASCADE,
  CONSTRAINT comment_notice_coverage_comment_id_report_comments_id_fk
    FOREIGN KEY (comment_id) REFERENCES report_comments(id) ON DELETE CASCADE
);
--> statement-breakpoint
WITH candidates AS (
  SELECT j.id, j.company_id, j.next_at, j.created_at, anchor.id AS comment_id, anchor.report_id,
    anchor.removed_at, lower(substring(j.event_key from '^report-comment:[^:]+:(.+)$')) AS recipient
  FROM delivery_jobs j JOIN report_comments anchor ON anchor.company_id=j.company_id
    AND anchor.id=CASE WHEN j.event_key ~* '^report-comment:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:.+$'
      THEN split_part(j.event_key, ':', 2)::uuid END
  WHERE j.event_key LIKE 'report-comment:%' AND j.created_at>now()-interval '24 hours'
    AND j.status IN ('pending','retry','processing','disabled','not_configured') AND j.attempts<5
    AND (j.managed_phase='unknown' OR (j.provider_id IS NULL AND COALESCE(j.managed_phase='prepared',j.attempts=0)))
), notices AS (
  SELECT *, first_value(id) OVER (
    PARTITION BY company_id, report_id, recipient
    ORDER BY (removed_at IS NULL) DESC, next_at, created_at, id
  ) AS keeper
  FROM candidates
), ranked AS (
  SELECT id, row_number() OVER (PARTITION BY company_id ORDER BY next_at,created_at,id) AS position
  FROM notices WHERE id=keeper
), merged AS (
  INSERT INTO comment_notice_coverage(job_id,comment_id)
  SELECT keeper,comment_id FROM notices JOIN ranked ON ranked.id=notices.keeper
  WHERE notices.id<>keeper AND ranked.position<=20 ON CONFLICT DO NOTHING
)
UPDATE delivery_jobs j SET status=CASE WHEN j.managed_phase='unknown' THEN 'uncertain' ELSE 'cancelled' END,
  comment_notice_receipt_only=COALESCE(j.managed_phase='unknown',false),
  next_at=CASE WHEN j.managed_phase IS DISTINCT FROM 'unknown' THEN 'infinity'
    WHEN j.status='processing' THEN now() ELSE j.next_at END,
  last_error=CASE WHEN j.managed_phase='unknown' THEN 'Existing comment notification restricted to receipt lookup'
    ELSE 'Existing comment notification coalesced or over company backlog limit' END
WHERE (
  EXISTS (SELECT 1 FROM notices WHERE notices.id=j.id)
  OR (j.event_key LIKE 'report-comment:%' AND j.managed_phase='unknown'
    AND j.status IN ('pending','retry','processing','disabled','not_configured','uncertain','queued'))
) AND NOT EXISTS (SELECT 1 FROM ranked WHERE ranked.id=j.id AND ranked.position<=20);
