import type { PoolClient } from 'pg';

export const commentNoticeWindow = "interval '24 hours'";
export const recentCommentNotice = `created_at > now() - ${commentNoticeWindow}`;
export const outstandingCommentNotice = `(status IN ('pending','retry','processing','not_configured','disabled','queued')
  OR (status='uncertain' AND COALESCE(managed_phase IN ('unknown','receipted'),false)))`;
export const unsentCommentNotice = `provider_id IS NULL
  AND COALESCE(managed_phase='prepared',attempts=0)`;
const backlogLimit = 20;
const dailyLimit = 100;

// Admission and administrator retries both hold the company row lock.
export async function commentNoticeCapacity(client: PoolClient, companyId: string) {
  const {rows:[usage]} = await client.query<{recent:number; pending:number}>(`
    SELECT count(*)::int AS recent, count(*) FILTER (WHERE ${outstandingCommentNotice})::int AS pending
    FROM delivery_jobs
    WHERE company_id=$1 AND event_key LIKE 'report-comment:%' AND ${recentCommentNotice}
  `,[companyId]);
  const backlog = backlogLimit-usage.pending;
  return {backlog, fresh:Math.max(0,Math.min(backlog,dailyLimit-usage.recent))};
}

export async function pendingCommentNotices(client: PoolClient, companyId: string, reportId: string, excludeId: string|null=null) {
  // A replayable notice can cover new comments without changing its reserved request.
  const {rows} = await client.query<{id:string; email:string; accepts_coverage:boolean}>(`
    SELECT j.id, lower(substring(j.event_key from '^report-comment:[^:]+:(.+)$')) AS email,
      (NOT j.comment_notice_receipt_only AND (
        (j.status IN ('pending','retry','processing','not_configured','disabled') AND (${unsentCommentNotice}))
        OR (j.status IN ('processing','retry') AND j.attempts<5
          AND j.managed_phase IS NOT DISTINCT FROM 'unknown' AND j.provider_id IS NULL)
      )) AS accepts_coverage
    FROM delivery_jobs j
    JOIN report_comments anchor ON anchor.company_id=j.company_id AND anchor.id::text=split_part(j.event_key,':',2)
    WHERE j.company_id=$1 AND anchor.report_id=$2 AND j.event_key LIKE 'report-comment:%'
      AND j.${recentCommentNotice} AND ${outstandingCommentNotice}
      AND j.id IS DISTINCT FROM $3::uuid
    ORDER BY accepts_coverage DESC,j.created_at,j.id FOR UPDATE OF j
  `,[companyId,reportId,excludeId]);
  const pending = new Map<string,(typeof rows)[number]>();
  for (const row of rows) if (!pending.has(row.email)) pending.set(row.email,row);
  return pending;
}

export async function canRequeueCommentNotice(client: PoolClient, companyId: string, id: string, alreadyPending: boolean) {
  const {rows:[notice]} = await client.query<{report_id:string; email:string}>(`
    SELECT anchor.report_id, lower(substring(j.event_key from '^report-comment:[^:]+:(.+)$')) AS email
    FROM delivery_jobs j
    JOIN report_comments anchor ON anchor.company_id=j.company_id AND anchor.id::text=split_part(j.event_key,':',2)
    WHERE j.id=$1 AND j.company_id=$2 AND j.${recentCommentNotice}
  `,[id,companyId]);
  if (!notice) return false;
  if (!alreadyPending && (await commentNoticeCapacity(client,companyId)).backlog<=0) return false;
  return !(await pendingCommentNotices(client,companyId,notice.report_id,id)).has(notice.email);
}
