ALTER TABLE expense_lines ADD COLUMN removed_at timestamptz;--> statement-breakpoint
ALTER TABLE expense_line_edits ADD COLUMN source text NOT NULL DEFAULT 'user';--> statement-breakpoint
ALTER TABLE expense_line_edits ADD COLUMN receipt_id uuid;--> statement-breakpoint
ALTER TABLE expense_line_edits ADD COLUMN field text;--> statement-breakpoint
ALTER TABLE expense_line_edits ADD COLUMN confidence integer;--> statement-breakpoint
ALTER TABLE expense_line_edits ADD COLUMN state text;--> statement-breakpoint
ALTER TABLE report_approvals DROP CONSTRAINT report_approval_stage;--> statement-breakpoint
CREATE UNIQUE INDEX report_approval_stage_active ON report_approvals(company_id,report_id,revision,stage) WHERE decision NOT IN ('reassigned','revoked');--> statement-breakpoint
CREATE FUNCTION claim_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is immutable', TG_TABLE_NAME; END; $$;--> statement-breakpoint
CREATE TRIGGER report_revisions_immutable BEFORE UPDATE OR DELETE ON report_revisions FOR EACH ROW EXECUTE FUNCTION claim_immutable();--> statement-breakpoint
CREATE TRIGGER export_batches_immutable BEFORE UPDATE OR DELETE ON export_batches FOR EACH ROW EXECUTE FUNCTION claim_immutable();
