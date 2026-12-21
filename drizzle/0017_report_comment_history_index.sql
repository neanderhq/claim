CREATE INDEX "report_comment_history_report_action" ON "report_comment_history" USING btree ("company_id","report_id","action","comment_id");
