ALTER TABLE expense_reports ADD COLUMN revision integer NOT NULL DEFAULT 0;--> statement-breakpoint
CREATE TABLE report_revisions (
 id uuid PRIMARY KEY, company_id uuid NOT NULL, report_id uuid NOT NULL, revision integer NOT NULL,
 snapshot jsonb NOT NULL, sha256 char(64) NOT NULL, created_by text NOT NULL REFERENCES auth_user(id),
 created_at timestamptz NOT NULL DEFAULT now(), supersedes_id uuid,
 CONSTRAINT report_revision_unique UNIQUE(company_id,report_id,revision),
 CONSTRAINT report_revision_company_id UNIQUE(company_id,id),
 CONSTRAINT report_revision_report_fk FOREIGN KEY(company_id,report_id) REFERENCES expense_reports(company_id,id),
 CONSTRAINT report_revision_supersedes_fk FOREIGN KEY(company_id,supersedes_id) REFERENCES report_revisions(company_id,id)
);--> statement-breakpoint
CREATE TABLE report_approvals (
 id uuid PRIMARY KEY, company_id uuid NOT NULL, report_id uuid NOT NULL, revision integer NOT NULL,
 stage text NOT NULL CHECK(stage IN ('manager','finance')), approver_id uuid NOT NULL,
 decision text NOT NULL DEFAULT 'pending' CHECK(decision IN ('pending','approved','changes_requested','revoked','reassigned')),
 reason text, decided_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT report_approval_stage UNIQUE(company_id,report_id,revision,stage),
 CONSTRAINT report_approval_report_fk FOREIGN KEY(company_id,report_id) REFERENCES expense_reports(company_id,id),
 CONSTRAINT report_approval_member_fk FOREIGN KEY(company_id,approver_id) REFERENCES memberships(company_id,id)
);--> statement-breakpoint
CREATE INDEX report_approval_queue ON report_approvals(company_id,approver_id,decision);--> statement-breakpoint
-- Preserve the retired pre-foundation export table while giving versioned finance batches the canonical name.
ALTER TABLE export_batches RENAME TO legacy_export_batches;--> statement-breakpoint
ALTER INDEX export_batches_pkey RENAME TO legacy_export_batches_pkey;--> statement-breakpoint
CREATE TABLE export_batches (
 id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id), version integer NOT NULL,
 created_by text NOT NULL REFERENCES auth_user(id), created_at timestamptz NOT NULL DEFAULT now(),
 report_revision_ids jsonb NOT NULL, csv_sha256 char(64) NOT NULL, pdf_sha256 char(64) NOT NULL,
 csv_bytes bytea NOT NULL, pdf_bytes bytea NOT NULL,
 CONSTRAINT export_batch_version UNIQUE(company_id,version), CONSTRAINT export_batch_company_id UNIQUE(company_id,id)
);--> statement-breakpoint
CREATE TABLE report_audit_links (
 id uuid PRIMARY KEY, company_id uuid NOT NULL, report_id uuid NOT NULL, from_revision integer NOT NULL,
 to_revision integer NOT NULL, action text NOT NULL, actor_id text NOT NULL REFERENCES auth_user(id),
 detail text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT report_audit_report_fk FOREIGN KEY(company_id,report_id) REFERENCES expense_reports(company_id,id)
);
