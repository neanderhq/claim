ALTER TABLE delivery_jobs
  ADD COLUMN managed_request text,
  ADD COLUMN managed_phase text;
--> statement-breakpoint
ALTER TABLE delivery_jobs DROP CONSTRAINT delivery_status;
--> statement-breakpoint
ALTER TABLE delivery_jobs ADD CONSTRAINT delivery_status CHECK (
  status IN ('pending','processing','retry','not_configured','disabled','qa_blocked','provider_accepted','uncertain','failed','cancelled','queued','rejected','expired')
);
--> statement-breakpoint
ALTER TABLE delivery_jobs ADD CONSTRAINT delivery_managed_request CHECK (
  (managed_request IS NULL AND managed_phase IS NULL)
  OR (managed_request IS NOT NULL AND managed_phase IS NOT NULL AND managed_phase IN ('prepared','unknown','receipted'))
);
--> statement-breakpoint
-- A prior provider attempt cannot safely acquire a new managed idempotency key.
-- The only replayable attempted rows have a complete record of definite SES throttling.
UPDATE delivery_jobs AS j
SET status='uncertain',last_error='Historical provider attempt needs reconciliation. Claim will not resubmit it automatically.'
WHERE j.status='processing' OR (
  j.attempts>0 AND j.status IN ('pending','retry','disabled','not_configured')
  AND NOT (
    j.status='retry'
    AND j.attempts=(SELECT count(*) FROM delivery_attempts a WHERE a.job_id=j.id
      AND a.status='retry' AND a.detail='Provider throttled this request before acceptance')
  )
);
