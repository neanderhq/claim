ALTER TABLE companies ADD COLUMN restored_from uuid REFERENCES companies(id);--> statement-breakpoint
CREATE INDEX company_restored_from ON companies(restored_from) WHERE restored_from IS NOT NULL;
