/** The file must stay: a version that was sent holds it, or a value was taken from it. `r` is the receipt, `report` its report. */
export const receiptIsEvidence = `(EXISTS (
  SELECT 1 FROM report_revisions frozen
  WHERE frozen.company_id=r.company_id AND frozen.report_id=report.id
    AND frozen.snapshot @> jsonb_build_object('receipts',jsonb_build_array(jsonb_build_object('id',r.id::text)))
) OR EXISTS (
  SELECT 1 FROM expense_line_edits edit JOIN expense_lines edited ON edited.company_id=edit.company_id AND edited.id=edit.line_id
  WHERE edit.company_id=r.company_id AND edited.report_id=report.id AND edit.receipt_id=r.id
))`;
