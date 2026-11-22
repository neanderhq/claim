import { all, now, one, run, transaction } from './db';
import { id } from './ids';
import { convertMoney, parseMoney } from './money';
import { enqueue } from './jobs';
import { nextReportStatus } from './workflow';
import type { User } from './auth';

function json(value: unknown) { return JSON.stringify(value); }
function parseJson<T>(value: string | null | undefined, fallback: T): T { try { return value ? JSON.parse(value) as T : fallback; } catch { return fallback; } }

export function listClaims(user: User, search = '', includeArchived = false) {
  const term = `%${search.trim()}%`;
  const archiveClause = includeArchived ? '' : 'AND c.archived_at IS NULL';
  return all(`SELECT c.id,c.title,c.status,c.currency,c.total_minor,c.company_total_minor,c.has_receipt,c.exception_json,c.updated_at,u.name owner_name FROM claims c JOIN users u ON u.id=c.user_id WHERE c.company_id=? ${archiveClause} AND (c.title LIKE ? OR u.name LIKE ?) ORDER BY c.updated_at DESC`, [user.company_id, term, term]).map((row: any) => ({ ...row, exceptions: parseJson(row.exception_json, []) }));
}
export function getClaim(user: User, claimId: string) {
  const claim = one<any>(`SELECT c.*,u.name owner_name FROM claims c JOIN users u ON u.id=c.user_id WHERE c.id=? AND c.company_id=? AND c.archived_at IS NULL`, [claimId, user.company_id]);
  if (!claim) return null;
  if (user.role === 'employee' && claim.user_id !== user.id) return null;
  const lines = all(`SELECT * FROM claim_line_items WHERE claim_id=? ORDER BY expense_date DESC, id`, [claimId]);
  const receipts = all(`SELECT id,original_name,mime_type,size_bytes,sha256,ocr_status,ocr_json,created_at FROM receipts WHERE claim_id=? ORDER BY created_at`, [claimId]).map((row: any) => ({ ...row, ocr: parseJson(row.ocr_json, null) }));
  return { ...claim, exceptions: parseJson(claim.exception_json, []), lines, receipts };
}
export function createClaim(user: User, input: { title: string; currency?: string; amount: string; merchant?: string; expenseDate?: string; description?: string; categoryId?: string; costCenterId?: string; businessPurpose?: string; billable?: boolean; conversionRate?: string; conversionDate?: string }) {
  if (!input.title?.trim()) throw new Error('Claim title is required');
  const currency = (input.currency || user.company_currency).toUpperCase();
  const amountMinor = parseMoney(input.amount);
  const companyTotal = currency === user.company_currency ? amountMinor : convertMoney(amountMinor, input.conversionRate || '');
  const claimId = id('claim'); const lineId = id('line'); const timestamp = now();
  const exceptions: string[] = [];
  if (!input.merchant?.trim()) exceptions.push('merchant_missing');
  if (!input.expenseDate) exceptions.push('date_missing');
  if (currency !== user.company_currency && !input.conversionDate) exceptions.push('conversion_date_missing');
  const policy = one<{receipt_threshold_minor:number}>(`SELECT receipt_threshold_minor FROM policies WHERE company_id=?`, [user.company_id]);
  if ((policy?.receipt_threshold_minor ?? 0) > 0 && amountMinor >= (policy?.receipt_threshold_minor ?? 0)) exceptions.push('receipt_required');
  if (input.merchant?.trim() && input.expenseDate) { const duplicate = one(`SELECT c.id FROM claims c JOIN claim_line_items li ON li.claim_id=c.id WHERE c.company_id=? AND c.user_id=? AND c.archived_at IS NULL AND li.merchant=? AND li.expense_date=? AND li.amount_minor=? AND li.currency=?`, [user.company_id,user.id,input.merchant.trim(),input.expenseDate,amountMinor,currency]); if (duplicate) exceptions.push('potential_duplicate'); }
  transaction(() => {
    run(`INSERT INTO claims(id,company_id,user_id,title,status,currency,total_minor,company_total_minor,conversion_rate,conversion_date,exception_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, [claimId,user.company_id,user.id,input.title.trim(),'draft',currency,amountMinor,companyTotal,input.conversionRate || null,input.conversionDate || null,json(exceptions),timestamp,timestamp]);
    run(`INSERT INTO claim_line_items(id,claim_id,description,merchant,expense_date,amount_minor,currency,category_id,cost_center_id,business_purpose,billable) VALUES(?,?,?,?,?,?,?,?,?,?,?)`, [lineId,claimId,input.description?.trim() || input.title.trim(),input.merchant?.trim() || null,input.expenseDate || null,amountMinor,currency,input.categoryId || null,input.costCenterId || null,input.businessPurpose?.trim() || null,input.billable ? 1 : 0]);
    run(`INSERT INTO audit_events(id,company_id,actor_id,action,entity_type,entity_id,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?)`, [id('audit'),user.company_id,user.id,'created','claim',claimId,json({ exceptions }),timestamp]);
  });
  return getClaim(user, claimId)!;
}
export function submitClaim(user: User, claimId: string) {
  const claim = getClaim(user, claimId); if (!claim || claim.user_id !== user.id) throw new Error('Claim not found');
  if (claim.status !== 'draft') throw new Error('Only draft claims can be submitted');
  if (claim.exceptions.length) throw new Error(`Resolve claim exceptions first: ${claim.exceptions.join(', ')}`);
  run(`UPDATE claims SET status='submitted',version=version+1,updated_at=? WHERE id=? AND company_id=? AND version=?`, [now(),claimId,user.company_id,claim.version]);
  return getClaim(user, claimId)!;
}
export function addReceipt(user: User, claimId: string, receipt: { receiptId: string; storagePath: string; digest: string; size: number; name: string; mime: string }) {
  const claim = getClaim(user, claimId); if (!claim || claim.user_id !== user.id || claim.status !== 'draft') throw new Error('Only your draft claims can receive uploads');
  run(`INSERT INTO receipts(id,company_id,claim_id,original_name,mime_type,size_bytes,sha256,storage_path,created_at) VALUES(?,?,?,?,?,?,?,?,?)`, [receipt.receiptId,user.company_id,claimId,receipt.name,receipt.mime,receipt.size,receipt.digest,receipt.storagePath,now()]);
  const remaining = claim.exceptions.filter((exception: string) => exception !== 'receipt_required');
  run(`UPDATE claim_line_items SET receipt_id=? WHERE claim_id=? AND receipt_id IS NULL`, [receipt.receiptId,claimId]);
  run(`UPDATE claims SET has_receipt=1,exception_json=?,updated_at=? WHERE id=?`, [JSON.stringify(remaining),now(),claimId]);
  enqueue(user.company_id, 'ocr', { receiptId: receipt.receiptId, storagePath: receipt.storagePath, mime: receipt.mime });
  return getClaim(user, claimId)!;
}
export function listReports(user: User) {
  const rows = user.role === 'employee' ? all(`SELECT r.*,u.name owner_name FROM reports r JOIN users u ON u.id=r.owner_id WHERE r.company_id=? AND r.owner_id=? AND r.archived_at IS NULL ORDER BY r.updated_at DESC`, [user.company_id,user.id]) : all(`SELECT r.*,u.name owner_name FROM reports r JOIN users u ON u.id=r.owner_id WHERE r.company_id=? AND r.archived_at IS NULL ORDER BY r.updated_at DESC`, [user.company_id]);
  return rows.map((row: any) => ({ ...row, claims: all(`SELECT c.id,c.title,c.status,c.company_total_minor FROM report_claims rc JOIN claims c ON c.id=rc.claim_id WHERE rc.report_id=?`, [row.id]) }));
}
export function getReport(user: User, reportId: string) {
  const report = one<any>(`SELECT r.*,u.name owner_name FROM reports r JOIN users u ON u.id=r.owner_id WHERE r.id=? AND r.company_id=? AND r.archived_at IS NULL`, [reportId,user.company_id]);
  if (!report || (user.role === 'employee' && report.owner_id !== user.id)) return null;
  const claims = all(`SELECT c.* FROM report_claims rc JOIN claims c ON c.id=rc.claim_id WHERE rc.report_id=?`, [reportId]);
  const revisions = all<any>(`SELECT * FROM report_revisions WHERE report_id=? ORDER BY revision_no DESC`, [reportId]).map((row: any) => ({ ...row, snapshot: parseJson(row.snapshot_json, {}) }));
  const approvals = revisions.length ? all(`SELECT a.*,u.name actor_name FROM approvals a JOIN users u ON u.id=a.actor_user_id WHERE a.revision_id IN (${revisions.map(() => '?').join(',')}) ORDER BY a.created_at`, revisions.map((r: any) => r.id)) : [];
  const comments = all(`SELECT c.*,u.name author_name FROM comments c JOIN users u ON u.id=c.author_id WHERE c.report_id=? ORDER BY c.created_at`, [reportId]);
  return { ...report, claims, revisions, approvals, comments };
}
export function createReport(user: User, title: string, claimIds: string[], dueDate?: string, managerId?: string) {
  if (!['admin','finance','manager','employee'].includes(user.role)) throw new Error('Invalid role');
  if (!title?.trim() || !claimIds.length) throw new Error('Report title and at least one claim are required');
  const reportId = id('report'); const timestamp = now();
  const claims = all<any>(`SELECT * FROM claims WHERE company_id=? AND id IN (${claimIds.map(() => '?').join(',')})`, [user.company_id, ...claimIds]);
  if (claims.length !== claimIds.length || claims.some((c) => c.user_id !== user.id && user.role === 'employee')) throw new Error('Report contains claims you cannot access');
  transaction(() => { run(`INSERT INTO reports(id,company_id,owner_id,manager_id,title,status,due_date,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)`, [reportId,user.company_id,user.id,managerId || null,title.trim(),'draft',dueDate || null,timestamp,timestamp]); for (const claimId of claimIds) run(`INSERT INTO report_claims(report_id,claim_id) VALUES(?,?)`, [reportId,claimId]); });
  return getReport(user, reportId)!;
}
function snapshotReport(reportId: string) {
  const claims = all<any>(`SELECT c.*,li.id line_id,li.description,li.merchant,li.expense_date,li.amount_minor line_amount_minor,li.currency line_currency,li.business_purpose,li.billable,li.receipt_id FROM report_claims rc JOIN claims c ON c.id=rc.claim_id JOIN claim_line_items li ON li.claim_id=c.id WHERE rc.report_id=? ORDER BY c.id,li.id`, [reportId]);
  return { reportId, capturedAt: now(), claims };
}
export function submitReport(user: User, reportId: string) {
  const report = getReport(user, reportId); if (!report || report.owner_id !== user.id) throw new Error('Report not found');
  if (!['draft','changes_requested'].includes(report.status)) throw new Error('Only draft or returned reports can be submitted');
  const revisionId = id('revision'); const timestamp = now(); const snapshot = snapshotReport(reportId);
  transaction(() => { run(`INSERT INTO report_revisions(id,report_id,revision_no,snapshot_json,submitted_at,created_at) VALUES(?,?,?,?,?,?)`, [revisionId,reportId,(report.revisions[0]?.revision_no || 0) + 1,json(snapshot),timestamp,timestamp]); run(`UPDATE reports SET status='submitted',current_revision_id=?,version=version+1,updated_at=? WHERE id=? AND version=?`, [revisionId,timestamp,reportId,report.version]); for (const claim of report.claims) run(`UPDATE claims SET status='in_report',updated_at=? WHERE id=? AND status='submitted'`, [timestamp,claim.id]); });
  const recipientRows = report.manager_id ? all<{email:string}>(`SELECT email FROM users WHERE id=? AND active=1`, [report.manager_id]) : all<{email:string}>(`SELECT email FROM users WHERE company_id=? AND role IN ('manager','finance') AND active=1`, [user.company_id]);
  for (const recipient of recipientRows) { enqueue(user.company_id,'approval_email',{to:recipient.email,subject:`Claim report submitted: ${report.title}`,text:`Report ${report.title} is ready for review.`}); const recipientUser = one<{id:string}>(`SELECT id FROM users WHERE email=?`, [recipient.email]); if (recipientUser) run(`INSERT INTO notifications(id,company_id,user_id,type,status,message,created_at) VALUES(?,?,?,?,?,?,?)`, [id('notification'),user.company_id,recipientUser.id,'report_submitted','unread',`Report ${report.title} is ready for review.`,now()]); }
  if (report.due_date) enqueue(user.company_id,'reminder_email',{to:user.email,subject:`Claim report due: ${report.title}`,text:`Report ${report.title} is due ${report.due_date}.`}, new Date(`${report.due_date}T09:00:00Z`).toISOString());
  return getReport(user, reportId)!;
}
export function approveReport(user: User, reportId: string, action: 'manager_approve'|'finance_approve'|'request_changes', comment?: string, expectedVersion?: number) {
  const report = getReport(user, reportId); if (!report) throw new Error('Report not found');
  const revision = report.revisions[0]; if (!revision) throw new Error('Report has no submitted revision');
  const expected = expectedVersion ?? report.version;
  if (expected !== report.version) throw new Error('Report changed; refresh before approving');
  const next = nextReportStatus(report.status as any, action);
  if (user.id === report.owner_id) throw new Error('Self-approval is not allowed');
  if (action === 'manager_approve' && !['manager','admin'].includes(user.role)) throw new Error('Manager approval requires manager role');
  if (action === 'finance_approve' && !['finance','admin'].includes(user.role)) throw new Error('Finance approval requires finance role');
  transaction(() => { run(`INSERT INTO approvals(id,revision_id,actor_user_id,role,status,comment,created_at) VALUES(?,?,?,?,?,?,?)`, [id('approval'),revision.id,user.id,user.role,action === 'request_changes' ? 'changes_requested' : 'approved',comment || null,now()]); run(`UPDATE reports SET status=?,version=version+1,updated_at=? WHERE id=? AND version=?`, [next,now(),reportId,expected]); });
  const owner = one<{email:string}>(`SELECT email FROM users WHERE id=?`, [report.owner_id]);
  if (owner) { enqueue(user.company_id,'approval_email',{to:owner.email,subject:`Claim report ${next.replaceAll('_',' ')}`,text:`Report ${report.title} moved to ${next.replaceAll('_',' ')} by ${user.name}.`}); run(`INSERT INTO notifications(id,company_id,user_id,type,status,message,created_at) VALUES(?,?,?,?,?,?,?)`, [id('notification'),user.company_id,report.owner_id,'report_status','unread',`Report ${report.title} moved to ${next.replaceAll('_',' ')}.`,now()]); }
  return getReport(user, reportId)!;
}
export function requestReportRevision(user: User, reportId: string, reason: string) {
  const report = getReport(user, reportId); if (!report || report.owner_id !== user.id) throw new Error('Report not found');
  if (!['approved','exported'].includes(report.status)) throw new Error('Only approved or exported reports can be revised');
  const revision = report.revisions[0];
  transaction(() => { run(`UPDATE report_revisions SET withdrawn_at=? WHERE id=?`, [now(), revision.id]); run(`UPDATE reports SET status='changes_requested',version=version+1,updated_at=? WHERE id=? AND version=?`, [now(), reportId, report.version]); run(`INSERT INTO approvals(id,revision_id,actor_user_id,role,status,comment,created_at) VALUES(?,?,?,?,?,?,?)`, [id('approval'),revision.id,user.id,user.role,'revision_requested',reason || 'Material correction requested',now()]); });
  return getReport(user, reportId)!;
}
export function addComment(user: User, reportId: string, body: string) { const report = getReport(user, reportId); if (!report) throw new Error('Report not found'); if (!body?.trim()) throw new Error('Comment is required'); run(`INSERT INTO comments(id,company_id,report_id,author_id,body,created_at) VALUES(?,?,?,?,?,?)`, [id('comment'),user.company_id,reportId,user.id,body.trim(),now()]); if (report.owner_id !== user.id) run(`INSERT INTO notifications(id,company_id,user_id,type,status,message,created_at) VALUES(?,?,?,?,?,?,?)`, [id('notification'),user.company_id,report.owner_id,'comment','unread',`New comment on ${report.title}.`,now()]); return getReport(user, reportId)!; }
