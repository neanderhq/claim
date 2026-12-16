-- Comment writers touch report_comments before delivery_jobs. Drain both before
-- taking the snapshot, including transactions that already claimed job row locks.
LOCK TABLE report_comments, delivery_jobs IN EXCLUSIVE MODE;
--> statement-breakpoint
CREATE TABLE comment_notice_coverage (
  job_id uuid NOT NULL REFERENCES delivery_jobs(id) ON DELETE CASCADE,
  comment_id uuid NOT NULL REFERENCES report_comments(id) ON DELETE CASCADE,
  PRIMARY KEY (job_id, comment_id)
);
--> statement-breakpoint
WITH notices AS (
  SELECT j.id, anchor.id AS comment_id, first_value(j.id) OVER (
    PARTITION BY j.company_id, anchor.report_id, lower(substring(j.event_key from '^report-comment:[^:]+:(.+)$'))
    ORDER BY (anchor.removed_at IS NULL) DESC, j.next_at, j.created_at, j.id
  ) AS keeper
  FROM delivery_jobs j JOIN report_comments anchor ON anchor.company_id=j.company_id
    AND anchor.id=CASE WHEN j.event_key ~ '^report-comment:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:.+$'
      THEN split_part(j.event_key, ':', 2)::uuid END
  WHERE j.event_key LIKE 'report-comment:%' AND j.created_at>now()-interval '24 hours'
    AND j.status IN ('pending','retry','disabled','not_configured') AND j.attempts<5
    AND j.provider_id IS NULL AND COALESCE(j.managed_phase='prepared',j.attempts=0)
), merged AS (
  INSERT INTO comment_notice_coverage(job_id,comment_id)
  SELECT keeper,comment_id FROM notices WHERE id<>keeper ON CONFLICT DO NOTHING
)
UPDATE delivery_jobs j SET status='cancelled', next_at='infinity', last_error='Coalesced with another comment notification'
FROM notices WHERE j.id=notices.id AND notices.id<>notices.keeper;
