ALTER TABLE expense_reports ADD COLUMN due_date date;--> statement-breakpoint
CREATE INDEX report_due_queue ON expense_reports(company_id,state,due_date) WHERE due_date IS NOT NULL;--> statement-breakpoint
CREATE TABLE report_comments (
 id uuid PRIMARY KEY, company_id uuid NOT NULL, report_id uuid NOT NULL, author_id uuid NOT NULL,
 body text NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 4000), created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT report_comment_report_fk FOREIGN KEY(company_id,report_id) REFERENCES expense_reports(company_id,id),
 CONSTRAINT report_comment_author_fk FOREIGN KEY(company_id,author_id) REFERENCES memberships(company_id,id)
);--> statement-breakpoint
CREATE INDEX report_comments_report_time ON report_comments(company_id,report_id,created_at,id);--> statement-breakpoint
CREATE TABLE csv_import_batches (
 id uuid PRIMARY KEY, company_id uuid NOT NULL, created_by uuid NOT NULL,
 import_type text NOT NULL CHECK(import_type IN ('employees','categories','expenses')),
 idempotency_key text NOT NULL, sha256 char(64) NOT NULL, csv text NOT NULL,
 status text NOT NULL DEFAULT 'previewed' CHECK(status IN ('previewed','applied')),
 result jsonb, created_at timestamptz NOT NULL DEFAULT now(), applied_at timestamptz,
 CONSTRAINT csv_import_company_key UNIQUE(company_id,idempotency_key),
 CONSTRAINT csv_import_company_fk FOREIGN KEY(company_id) REFERENCES companies(id),
 CONSTRAINT csv_import_creator_fk FOREIGN KEY(company_id,created_by) REFERENCES memberships(company_id,id)
);--> statement-breakpoint
CREATE TABLE report_due_reminders (
 company_id uuid NOT NULL, report_id uuid NOT NULL, due_date date NOT NULL, reminder_days integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(company_id,report_id,due_date,reminder_days),
 FOREIGN KEY(company_id,report_id) REFERENCES expense_reports(company_id,id)
);
