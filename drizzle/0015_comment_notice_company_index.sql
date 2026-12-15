CREATE INDEX delivery_jobs_comment_company ON delivery_jobs (company_id)
WHERE event_key LIKE 'report-comment:%';
