// Adapted from the named team_esignature automation, delivery schema and tick route.
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { getCommentNoticeReservationPool } from '../db/client';
import { eligibleVersionedAccountLink, enrollmentVersionMatches, reservePasswordMutation, resetVersionMatches } from './auth';
import { emailConfigured, emailRequest } from './managed-email';
import { transaction } from './transaction';
import {
  approvalNoticeRetired, currentApprovalNotice, financeNoticeKey, isApprovalNotice, obsoleteApprovalNotice,
  overdueApprovalReceipt, queueEmail, remainingApprovalNoticeCapacity, seal, sealRequest, unseal, unsealRequest,
  unsentApprovalNotice, type Message,
} from './email';
import { emailLogo } from './logo';
import { renderEmail } from './email-template';
import { HttpError } from './http';
import { runOcrJobs } from './ocr';
import { appOrigin } from './config';
import { matchesTick, tickToken } from './scheduling';
import { assertInvitationCapacity } from './invitation-budget';
import { canRequeueCommentNotice, commentNoticeWindow, outstandingCommentNotice, recentCommentNotice, unsentCommentNotice } from './comment-notices';
import { reportVisibility, reviewerAssignment } from './reviewer-assignment';
import { refreshSignupPublisher } from './signup-publisher';
type Phase = 'prepared' | 'unknown' | 'receipted';
type Delivery = {status:string; detail:string; providerId?:string; phase?:Phase; releaseReservation?:boolean; retryAfterSeconds?:number};
type Job = {
  id:string; company_id:string|null; event_key:string; payload:string; company_name:string|null; logo_version:string|null; created_at_exact:string;
  prior_status:string; claim_until:string; attempts:number; managed_request:string|null; managed_phase:Phase|null;
  comment_notice_receipt_only:boolean;
};

const reminderRecipients = `
  FROM memberships m
  JOIN auth_user u ON u.id=m.user_id
  JOIN expense_reports r ON r.company_id=m.company_id AND r.id=$2
  WHERE m.company_id=$1 AND m.active
    AND r.state IN ('submitted','manager_review','finance_review','changes_requested')
    AND (m.id=r.owner_id OR ${reviewerAssignment('m.id','m.role',true)})
`;
const reminderDateChanged = 'Report due date changed before this reminder was sent';
const reminderSubject = 'Neander Expense Management report due date reminder · ';
const reminderText = (title:string, dueDate:string, reportId:string) =>
  `The due date for your Neander Expense Management report “${title}” is ${dueDate}. Sign in to review it: ${appOrigin()}/claims?id=${encodeURIComponent(reportId)}`;
const reminderDays = `CASE WHEN r.due_date-current_date>=2 THEN 7 WHEN r.due_date-current_date=1 THEN 1
  WHEN r.due_date-current_date=0 THEN 0 ELSE -7*((current_date-r.due_date+6)/7) END`;
// A legacy message has no revision in its key. Timestamps cannot identify
// which revision the scheduler saw when a resubmission was in flight.
const legacyFirstRevisionAt = (queuedAt: string) => `r.revision=1 AND EXISTS (
  SELECT 1 FROM report_revisions revision
  WHERE revision.company_id=r.company_id AND revision.report_id=r.id
    AND revision.revision=1 AND revision.created_at<=${queuedAt}
)`;
const isCommentNotice = (eventKey:string) => eventKey.startsWith('report-comment:');
const hasCoveredComment = (jobId:string, anchorId:string) => `(
  EXISTS (SELECT 1 FROM report_comments comment WHERE comment.id=${anchorId}
    AND comment.company_id=r.company_id AND comment.report_id=r.id AND comment.removed_at IS NULL)
  OR EXISTS (SELECT 1 FROM comment_notice_coverage coverage
    JOIN report_comments comment ON comment.id=coverage.comment_id
    WHERE coverage.job_id=${jobId} AND comment.company_id=r.company_id
      AND comment.report_id=r.id AND comment.removed_at IS NULL)
)`;

export { emailConfigured };
export function emailKindForEvent(message: Message, eventKey: string) {
  if (message.verification) return 'verification';
  if (message.resetIdentifier || eventKey.startsWith('reset:') || message.subject.startsWith('Reset')) return 'reset';
  if (eventKey.startsWith('invitation:')) return 'invitation';
  if (eventKey.startsWith('report-reason:')) return 'reason_needed';
  if (eventKey.startsWith('report-reason-given:')) return 'reason_given';
  if (eventKey.startsWith('report-due:')) return 'reminder';
  if (eventKey.startsWith('report-comment:')) return 'comment';
  if (eventKey.startsWith('approval:')) return message.text.includes('finance review') ? 'finance_review' : 'manager_review';
  if (eventKey.startsWith('decision:')) {
    if (/approved/i.test(message.subject)) return 'approved';
    if (/changes (?:were )?requested/i.test(message.subject)) return 'changes_requested';
    return message.text.includes('finance review') ? 'finance_review' : 'manager_review';
  }
  // Older queued report messages may have hashed event keys; their copy still identifies the event.
  if (/due date reminder/i.test(message.subject)) return 'reminder';
  if (/comment on/i.test(message.subject)) return 'comment';
  if (/approved/i.test(message.subject)) return 'approved';
  if (/changes requested/i.test(message.subject)) return 'changes_requested';
  if (/finance review/i.test(message.subject + message.text)) return 'finance_review';
  if (/ready for review|manager review/i.test(message.subject + message.text)) return 'manager_review';
  return 'report_update';
}
function parseReceipt(receipt: unknown): Delivery | undefined {
  if (!receipt || typeof receipt !== 'object' || !('status' in receipt)) return;
  const phase = 'receipted';
  switch (receipt.status) {
    case 'queued': return {phase,status:'queued',detail:'Saved by Neander and waiting for submission'};
    case 'accepted':
      if ('provider_message_id' in receipt && typeof receipt.provider_message_id==='string' && receipt.provider_message_id.length>0) {
        return {phase,status:'provider_accepted',detail:'Accepted by SES; inbox delivery is unverified',providerId:receipt.provider_message_id};
      }
      return;
    case 'rejected': {
      const code = 'error_code' in receipt && typeof receipt.error_code==='string' && /^[A-Za-z0-9_]{1,80}$/.test(receipt.error_code)
        ? ' (' + receipt.error_code + ')' : '';
      return {phase,status:'rejected',detail:'SES rejected the submission'+code};
    }
    case 'expired': return {phase,status:'expired',detail:'The managed send window closed before submission'};
    case 'uncertain': return {phase,status:'uncertain',detail:'SES may have accepted the email. Neander can retry once after an ambiguous submission, which can produce two copies.'};
  }
}

async function eligibleEmail(c: PoolClient, job: Job, message: Message): Promise<boolean | 'deferred'> {
  if (message.enrollmentIdentifier) {
    if (!await reservePasswordMutation(c,message.to)) return 'deferred' as const;
    return Boolean((await c.query(
      `SELECT v.id FROM auth_verification v WHERE v.identifier=$1 AND v.value=$2 AND v.expires_at>now()
        AND ${enrollmentVersionMatches}
        AND NOT EXISTS (SELECT 1 FROM auth_user WHERE lower(email)=$2 AND email_verified)
        AND ($3::uuid IS NULL OR EXISTS (
          SELECT 1 FROM invitations i JOIN memberships m ON m.company_id=i.company_id AND m.id=i.invited_by
          WHERE i.id=$3 AND i.email=$2 AND i.accepted_at IS NULL AND i.revoked_at IS NULL
            AND i.expires_at>now() AND m.active AND m.role='admin'
        ))`,
      [message.enrollmentIdentifier,message.to,message.enrollmentInvitationId??null],
    )).rowCount);
  }
  const { accountId } = message;
  if (accountId) {
    const user = (await c.query('SELECT email,email_verified FROM auth_user WHERE id=$1',[accountId])).rows[0];
    if (!user || user.email.toLowerCase()!==message.to.toLowerCase() || !message.expiresAt || message.expiresAt<=Date.now() || (message.verification && user.email_verified)) return false;
    const identifier=message.resetIdentifier ?? (job.event_key.startsWith('verification:') ? job.event_key.slice('verification:'.length) : undefined);
    if (!identifier) {
      if (!message.verification) return true;
      if (!await reservePasswordMutation(c,message.to)) return 'deferred' as const;
      const version=await c.query('SELECT 1 FROM auth_verification WHERE identifier=$1',['password-version:'+accountId]);
      return !version.rowCount;
    }
    const live=await c.query('SELECT 1 FROM auth_verification WHERE identifier=$1 AND value=$2 AND expires_at>clock_timestamp()',
      [identifier,accountId]);
    if (!live.rowCount) return false;
    if (!await reservePasswordMutation(c,message.to)) return 'deferred' as const;
    return eligibleVersionedAccountLink(c,identifier,accountId);
  }
  const reminder = job.event_key.startsWith('report-due:');
  const reportReminder = job.event_key.match(/^report-due:([0-9a-f-]{36}):(\d{4}-\d{2}-\d{2}):(-?\d+):(?:r([1-9]\d{0,8}):)?(.+)$/i);
  const reportComment = job.event_key.match(/^report-comment:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):(.+)$/i);
  const pendingApproval = "ap.revision=r.revision AND ap.decision='pending' AND m.role IN ('admin','manager','finance')";
  const financeDecision = job.event_key.match(financeNoticeKey);
  if (financeDecision) {
    const [,reportId,revision,recipientId]=financeDecision;
    return Boolean((await c.query(`
      SELECT 1 FROM expense_reports r
      JOIN memberships m ON m.company_id=r.company_id AND m.id::text=lower($4)
      JOIN auth_user u ON u.id=m.user_id
      WHERE r.company_id=$1 AND r.id::text=lower($2) AND r.revision::text=$3 AND r.state='finance_review'
        AND m.active AND m.role='finance' AND lower(u.email)=lower($5)
    `,[job.company_id,reportId,revision,recipientId,message.to])).rowCount);
  }
  const ownerDecision = job.event_key.match(/^decision:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):([1-9][0-9]{0,8}):(manager|finance)$/i);
  if (ownerDecision) {
    const [,reportId,revision,stage] = ownerDecision;
    return Boolean((await c.query(`
      SELECT 1 FROM expense_reports r
      JOIN memberships m ON m.company_id=r.company_id AND m.id=r.owner_id
      JOIN auth_user u ON u.id=m.user_id
      WHERE r.company_id=$1 AND r.id=$2 AND r.revision=$3 AND m.active AND lower(u.email)=lower($5)
        AND EXISTS (
          SELECT 1 FROM report_approvals ap
          WHERE ap.company_id=r.company_id AND ap.report_id=r.id AND ap.revision=$3 AND ap.stage=$4
            AND ((ap.decision='changes_requested' AND r.state='changes_requested')
              OR (ap.stage='finance' AND ap.decision='approved' AND r.state IN ('approved','exported','archived')))
        )
    `,[job.company_id,reportId,revision,stage,message.to])).rowCount);
  }
  if (message.report) {
    const {id, recipientId, approvalId, role} = message.report;
    return Boolean((await c.query(`
      SELECT 1 FROM expense_reports r
      JOIN memberships m ON m.company_id=r.company_id AND m.id=$3
      JOIN auth_user u ON u.id=m.user_id
      WHERE r.company_id=$1 AND r.id=$2 AND m.active AND lower(u.email)=lower($4)
        AND ${reportVisibility('m.id','m.role')}
        AND ($5::text IS NULL OR m.role=$5)
        AND (NOT $7::boolean OR (
          r.state IN ('submitted','manager_review','finance_review','changes_requested') AND r.due_date::text=$9
          AND (r.revision=$10::integer OR ($10::integer IS NULL AND ${legacyFirstRevisionAt('$13')}))
          AND ($10::integer IS NOT NULL OR $11=$12||r.title)
        ))
        AND ($8::uuid IS NULL OR ${hasCoveredComment('$14','$8')})
        AND (($6::uuid IS NULL AND (NOT $7::boolean OR r.owner_id=m.id)) OR EXISTS (
          SELECT 1 FROM report_approvals ap WHERE ap.company_id=r.company_id AND ap.report_id=r.id
            AND ap.approver_id=m.id AND ${pendingApproval} AND ($6::uuid IS NULL OR ap.id=$6)
        ))
    `,[job.company_id,id,recipientId,message.to,role??null,approvalId??null,reminder,reportComment?.[1]??null,
      reportReminder?.[2]??null,reportReminder?.[4]??null,message.subject,reminderSubject,job.created_at_exact,job.id])).rowCount);
  }
  const legacyApproval = job.event_key.match(/^approval:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i)?.[1];
  if (legacyApproval) {
    return Boolean((await c.query(`
      SELECT 1 FROM report_approvals ap
      JOIN expense_reports r ON r.company_id=ap.company_id AND r.id=ap.report_id
      JOIN memberships m ON m.company_id=ap.company_id AND m.id=ap.approver_id
      JOIN auth_user u ON u.id=m.user_id
      WHERE ap.company_id=$1 AND ap.id=$2 AND m.active AND lower(u.email)=lower($3) AND ${pendingApproval}
        AND ((ap.stage='manager' AND r.state IN ('submitted','manager_review'))
          OR (ap.stage='finance' AND r.state='finance_review'))
    `,[job.company_id,legacyApproval,message.to])).rowCount);
  }
  if (reportReminder) {
    const [,reportId,dueDate,threshold,revision,email]=reportReminder;
    if(email.toLowerCase()!==message.to.toLowerCase())return false;
    return Boolean((await c.query(`
      SELECT 1 FROM expense_reports r
      JOIN report_due_reminders d ON d.company_id=r.company_id AND d.report_id=r.id AND d.due_date=r.due_date
      JOIN memberships m ON m.company_id=r.company_id
      JOIN auth_user u ON u.id=m.user_id
      WHERE r.company_id=$1 AND r.id::text=lower($2) AND r.due_date::text=$3 AND d.reminder_days::text=$4
        AND r.state IN ('submitted','manager_review','finance_review','changes_requested')
        AND (r.revision=$6::integer OR ($6::integer IS NULL AND ${legacyFirstRevisionAt('$9')}))
        AND ($6::integer IS NOT NULL OR $7=$8||r.title)
        AND m.active AND lower(u.email)=lower($5)
        AND (r.owner_id=m.id OR EXISTS (
          SELECT 1 FROM report_approvals ap WHERE ap.company_id=r.company_id AND ap.report_id=r.id
            AND ap.approver_id=m.id AND ${pendingApproval}
        ))
    `,[job.company_id,reportId,dueDate,threshold,message.to,revision??null,message.subject,reminderSubject,job.created_at_exact])).rowCount);
  }
  if (reportComment) {
    const [,commentId,email]=reportComment;
    if(email.toLowerCase()!==message.to.toLowerCase())return false;
    return Boolean((await c.query(`
      SELECT 1 FROM report_comments comment
      JOIN expense_reports r ON r.company_id=comment.company_id AND r.id=comment.report_id
      JOIN memberships m ON m.company_id=comment.company_id
      JOIN auth_user u ON u.id=m.user_id
      WHERE comment.company_id=$1 AND comment.id=$2
        AND ${hasCoveredComment('$4','$2')}
        AND m.active AND lower(u.email)=lower($3)
        AND ${reportVisibility('m.id','m.role')}
    `,[job.company_id,commentId,message.to,job.id])).rowCount);
  }
  if (!job.event_key.startsWith('invitation:')) {
    // Old report jobs lack a trustworthy recipient binding.
    return !/^(report-due|report-comment|report-reason|report-reason-given|approval|decision):/.test(job.event_key) && !message.text.includes('/claims?id=');
  }
  return Boolean((await c.query(
    "SELECT i.id FROM invitations i JOIN memberships m ON m.company_id=i.company_id AND m.id=i.invited_by WHERE i.id=$1 AND i.company_id=$2 AND i.email=$3 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>now() AND m.active AND m.role='admin'",
    [job.event_key.slice(11),job.company_id,message.to],
  )).rowCount);
}

async function ineligibleEmailReason(c: PoolClient, job: Job, message: Message) {
  const eligibility=await eligibleEmail(c,job,message);
  if (eligibility==='deferred') return 'deferred';
  if (eligibility) return null;
  if (message.enrollmentIdentifier || message.accountId || job.event_key.startsWith('invitation:')) return 'Account or invitation link is no longer eligible';
  const reminder=job.event_key.match(/^report-due:([0-9a-f-]{36}):(\d{4}-\d{2}-\d{2}):/i);
  if (reminder && (await c.query(`
    SELECT 1 FROM expense_reports WHERE company_id=$1 AND id::text=lower($2)
      AND state IN ('submitted','manager_review','finance_review','changes_requested')
      AND due_date::text IS DISTINCT FROM $3
  `,[job.company_id,reminder[1],reminder[2]])).rowCount) return reminderDateChanged;
  return 'Report recipient is no longer eligible';
}

async function deliver(job: Job, transport: typeof fetch): Promise<Delivery | null> {
  const key = 'claim-' + job.id;
  const mayHaveSubmitted = job.managed_phase==='unknown' || job.managed_phase==='receipted';
  let lookup = job.comment_notice_receipt_only || job.managed_phase==='receipted' || job.prior_status==='uncertain';
  const message = lookup ? null : unseal(job.payload);
  const reason = message ? await transaction(async c => {
    // Read eligibility and the cancellation reason from the same due-date snapshot.
    if (!message.accountId && !message.enrollmentIdentifier) await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return ineligibleEmailReason(c,job,message);
  }) : null;
  if (reason==='deferred') return {status:'retry',detail:'Password update is in progress',retryAfterSeconds:60};
  if (reason) {
    if (!mayHaveSubmitted) return {status:'cancelled',detail:reason};
    lookup = true;
  }
  if (message?.to.toLowerCase().endsWith('.test')) return {status:'qa_blocked',detail:'Synthetic .test recipient'};
  if (!emailConfigured() || process.env.NODE_ENV!=='production') {
    if (lookup) return {status:job.prior_status==='queued'?'queued':'uncertain',detail:'Managed receipt lookup is unavailable'};
    if (mayHaveSubmitted) return {status:'retry',detail:'Managed receipt service is unavailable'};
    return emailConfigured()
      ? {status:'disabled',detail:'Dispatch is disabled outside the production build'}
      : {status:'not_configured',detail:'Neander managed email is unavailable'};
  }

  const commentNotice = Boolean(job.company_id) && isCommentNotice(job.event_key);
  const reserve = (body:string) => {
    const sql = `
    UPDATE delivery_jobs SET managed_request=COALESCE(managed_request,$3),
      approval_receipt_started_at=CASE WHEN ${isApprovalNotice}
        THEN COALESCE(approval_receipt_started_at,clock_timestamp()) END,
      managed_phase='unknown',attempts=attempts+1
    WHERE id=$1 AND status='processing' AND next_at=$2::timestamptz
    `;
    const values=[job.id,job.claim_until,job.managed_request??sealRequest(body)];
    return commentNotice
      ? getCommentNoticeReservationPool().query(sql,values)
      : transaction(c => c.query(sql,values));
  };
  let body: string | undefined;
  if (!lookup && message) {
    if (job.managed_request) body = unsealRequest(job.managed_request);
    else {
      const rendered=renderEmail({...message,kind:emailKindForEvent(message,job.event_key),company:job.company_name??undefined,logo:emailLogo(job.logo_version)});
      body=JSON.stringify({to:[message.to],subject:message.subject,...rendered});
    }
    // Save the exact request and reserve one attempt before touching the gateway.
    // A process reaped after this point can replay the same key and bytes.
    if (!commentNotice && !(await reserve(body)).rowCount) return null;
  }
  const send = (requestBody: string | undefined) => emailRequest(key,requestBody,transport).catch(() => null);
  let res: Response | null;
  if (message && body!==undefined && job.company_id) {
    // The attempt and its exact payload are durable. Hold a shared lock through the
    // gateway handoff so a committed company access change wins the final check.
    let submissionStarted=false;
    const submission = await transaction(async c => {
      await c.query("SET LOCAL lock_timeout = '5s'");
      const company = await c.query('SELECT id FROM companies WHERE id=$1 FOR SHARE',[job.company_id]);
      const reason = company.rowCount ? await ineligibleEmailReason(c,job,message) : 'Company is unavailable';
      if (reason) return {eligible:false as const,reason};
      // Keep comment coverage writable until the locked eligibility check.
      if (commentNotice) {
        // A notice can age out while waiting for the company lock.
        const {rows:[notice]}=await c.query<{within_window:boolean}>(
          `SELECT $1::timestamptz > clock_timestamp() - ${commentNoticeWindow} AS within_window`,[job.created_at_exact],
        );
        if (!notice.within_window) return 'comment_window_closed' as const;
        const reservation=await reserve(body!).catch(() => null);
        if (!reservation) return 'reservation_unavailable' as const;
        if (!reservation.rowCount) return 'claim_lost' as const;
      }
      submissionStarted=true;
      return {eligible:true as const,response:await send(body)};
    }).catch((error: unknown)=>{
      if (!submissionStarted && error && typeof error==='object' && 'code' in error && error.code==='55P03') return 'lock_busy' as const;
      throw error;
    });
    if (submission==='claim_lost') return null;
    if (submission==='reservation_unavailable') return {
      status:'retry',detail:'The delivery attempt could not be reserved',
    };
    if (submission==='lock_busy') return {
      status:'retry',
      releaseReservation:!commentNotice,
      detail:'Company access is changing; the gateway was not contacted for this attempt',
    };
    if (submission==='comment_window_closed') {
      if (!mayHaveSubmitted) return {status:'expired',detail:expiredCommentDetail};
      lookup=true;
      res=await send(undefined);
    } else if (submission.eligible) res=submission.response;
    else {
      if (submission.reason==='deferred') return {status:'retry',detail:'Password update is in progress',retryAfterSeconds:60,releaseReservation:true};
      if (!mayHaveSubmitted) {
        if (commentNotice) return {status:'cancelled',detail:submission.reason};
        return submission.reason===reminderDateChanged
          ? {status:'cancelled',detail:submission.reason,releaseReservation:true}
          : {status:'cancelled',detail:submission.reason,phase:'prepared'};
      }
      lookup=true;
      res=await send(undefined);
    }
  } else res=await send(body);
  if (res?.ok) {
    const receipt = parseReceipt(await res.json().catch(() => null));
    if (receipt) return receipt;
  }
  if (lookup) {
    return {status:job.prior_status==='queued'&&res?.status!==404?'queued':'uncertain',detail:'Managed receipt is currently unavailable'};
  }
  if (res?.status===409) return {status:'rejected',detail:'Managed email key was already used for a different message'};
  if (res && res.status>=400 && res.status<500 && res.status!==408 && !mayHaveSubmitted) {
    if (res.status===400) return {status:'rejected',detail:'Managed email rejected the request',phase:'prepared' as const};
    if (res.status!==429 || job.attempts>=4) return {status:'failed',detail:'Managed email HTTP '+res.status,phase:'prepared' as const};
    return {status:'retry',detail:'Managed email throttled the request before queueing',phase:'prepared' as const};
  }
  const detail = res ? 'Managed email HTTP '+res.status+'; the request outcome is unknown' : 'Managed email response was lost';
  return {status:job.attempts>=4?'uncertain':'retry',detail};
}
async function attempt(client: PoolClient, id: string, result: Delivery) {
  await client.query('INSERT INTO delivery_attempts (id,job_id,status,detail) VALUES ($1,$2,$3,$4)',[randomUUID(),id,result.status,result.detail]);
}
export function authenticateTick(request: Request) {
  const secret=tickToken(false);
  if(!secret)throw new HttpError(503,'Neander Expense Management job authentication is not configured.');
  const header=request.headers.get('authorization')??'';
  if(matchesTick(header,tickToken(true)!))return true;
  if(matchesTick(header,secret))return false;
  throw new HttpError(401,'Scheduler authentication failed.');
}
export function canRetryDelivery(status:string,attempts:number,phase:Phase|null,hasPayload:boolean) {
  return hasPayload && attempts<5 && (status==='failed'||status==='not_configured') &&
    (phase==='prepared'||(phase===null&&attempts===0));
}

export async function retryDelivery(client: PoolClient, id: string, companyId: string) {
  const row=(await client.query(
    `SELECT event_key,status,attempts,managed_phase,payload<>'' AS has_payload,
       CASE WHEN ${isApprovalNotice} THEN ${currentApprovalNotice} END AS current_approval
     FROM delivery_jobs WHERE id=$1 AND company_id=$2 FOR UPDATE`,
    [id,companyId],
  )).rows[0];
  if (!row || !canRetryDelivery(row.status,row.attempts,row.managed_phase,row.has_payload)) return 0;
  if (row.current_approval !== null && (
    !row.current_approval || (row.status==='failed' && !await remainingApprovalNoticeCapacity(client,companyId))
  )) return 0;
  if (row.status==='failed' && row.event_key.startsWith('invitation:')) await assertInvitationCapacity(client,companyId,0,1);
  if (row.event_key.startsWith('report-comment:') &&
    !await canRequeueCommentNotice(client,companyId,id,row.status==='not_configured')) return 0;
  return (await client.query("UPDATE delivery_jobs SET status='retry',next_at=now() WHERE id=$1",[id])).rowCount;
}

type DeliveryPreference = 'account-send' | 'account-reset' | 'account-enrollment' | 'account-receipt' | 'company';

const eligibleAccountSend = `company_id IS NULL AND status IN ('pending','retry','not_configured','disabled')
  AND (managed_phase IS NULL OR managed_phase='prepared' OR (status='retry' AND managed_phase='unknown'))`;

const overdueInvitationReceipt = `COALESCE(managed_phase IN ('unknown','receipted'),false) AND EXISTS (
  SELECT 1 FROM invitations i WHERE i.company_id=delivery_jobs.company_id
    AND delivery_jobs.event_key='invitation:' || i.id::text AND i.expires_at<now()-interval '1 day'
)`;
const expiredReceiptDetail = 'The invitation expired and the automatic receipt lookup window ended without confirmation';
const overdueCommentNotice = `event_key LIKE 'report-comment:%'
  AND (${unsentCommentNotice}) AND NOT (${recentCommentNotice})`;
const expiredCommentDetail = 'The comment notification window expired';
// Allow another day for receipts after the 24-hour submission window closes.
const overdueCommentReceipt = `event_key LIKE 'report-comment:%'
  AND managed_phase IN ('unknown','receipted') AND created_at <= now() - interval '48 hours'`;
const expiredCommentReceiptDetail = 'The automatic comment receipt lookup window ended without confirmation';
const expiredApprovalReceiptDetail = 'The automatic approval receipt lookup window ended without confirmation';

export async function runJobs(transport: typeof fetch=fetch, max=20, first:DeliveryPreference='account-send') {
  await transaction(async client => {
    const stale=await client.query(`
      UPDATE delivery_jobs
      SET status=CASE WHEN NOT comment_notice_receipt_only AND attempts<5 AND (managed_phase IN ('prepared','unknown')
        OR (${isApprovalNotice} AND (${unsentApprovalNotice}))
        OR (event_key LIKE 'report-comment:%' AND (${unsentCommentNotice}))) THEN 'retry' ELSE 'uncertain' END,
        last_error='Email worker was interrupted before it recorded the outcome'
      WHERE status='processing' AND next_at<now() RETURNING id,status
    `);
    for (const row of stale.rows) await attempt(client,row.id,{status:row.status,detail:'Interrupted email worker'});
    const overdue=await client.query(`
      WITH overdue AS (
        SELECT id, (${obsoleteApprovalNotice}) AS obsolete_approval FROM delivery_jobs
        WHERE next_at<>'infinity' AND (
          (status IN ('queued','uncertain','retry') AND ${overdueInvitationReceipt})
          OR (status<>'processing' AND ${outstandingCommentNotice} AND (${overdueCommentReceipt}))
          OR (status<>'processing' AND ${outstandingCommentNotice} AND ${overdueCommentNotice})
          OR (status<>'processing' AND (${obsoleteApprovalNotice}))
          OR (status IN ('queued','uncertain','retry','disabled','not_configured','pending') AND (${overdueApprovalReceipt}))
        )
        ORDER BY next_at,id LIMIT 100 FOR UPDATE SKIP LOCKED
      )
      UPDATE delivery_jobs SET
        status=CASE WHEN overdue.obsolete_approval THEN 'cancelled'
          WHEN managed_phase IN ('unknown','receipted') THEN 'uncertain' ELSE 'expired' END,
        next_at='infinity',
        last_error=CASE WHEN overdue.obsolete_approval THEN $4 WHEN (${overdueApprovalReceipt}) THEN $5
          WHEN (${overdueCommentReceipt}) THEN $3
          WHEN event_key LIKE 'report-comment:%' THEN $2 ELSE $1 END
      FROM overdue WHERE delivery_jobs.id=overdue.id RETURNING delivery_jobs.id,status,last_error
    `,[expiredReceiptDetail,expiredCommentDetail,expiredCommentReceiptDetail,approvalNoticeRetired,expiredApprovalReceiptDetail]);
    for (const row of overdue.rows) await attempt(client,row.id,{status:row.status,detail:row.last_error});
  });
  let processed = 0;
  for (let i=0;i<max;i++) {
    const preference:DeliveryPreference=i===1?'company':first;
    const job = await transaction(async client => (await client.query<Job>(`
      WITH due AS (
        SELECT id,status FROM delivery_jobs
        WHERE next_at<=now() AND (
          (status IN ('pending','retry','not_configured','disabled') AND attempts<5)
          OR (status IN ('queued','uncertain') AND managed_phase IN ('unknown','receipted'))
        ) AND NOT (${overdueInvitationReceipt}) AND NOT (${overdueCommentNotice})
          AND NOT COALESCE((${overdueCommentReceipt}),false)
          AND NOT (${obsoleteApprovalNotice})
          AND NOT (${overdueApprovalReceipt})
        ORDER BY CASE
          WHEN $1::text='company' AND company_id IS NOT NULL THEN 0
          WHEN $1::text='account-reset' AND (${eligibleAccountSend}) AND event_key LIKE 'reset:%'
            AND EXISTS (
              SELECT 1 FROM auth_verification v
              WHERE v.identifier=substring(delivery_jobs.event_key from 7) AND v.expires_at>now()
                AND ${resetVersionMatches}
            ) THEN 0
          WHEN $1::text='account-enrollment' AND (${eligibleAccountSend})
            AND split_part(event_key,':',1) IN ('enrollment-invite','enrollment-setup')
            AND EXISTS (
              SELECT 1 FROM auth_verification v
              WHERE v.identifier=split_part(delivery_jobs.event_key,':',2) AND v.expires_at>now()
                AND ${enrollmentVersionMatches}
                AND (delivery_jobs.event_key LIKE 'enrollment-setup:%' OR EXISTS (
                  SELECT 1 FROM invitations i
                  JOIN memberships inviter ON inviter.company_id=i.company_id AND inviter.id=i.invited_by
                  WHERE i.id::text=split_part(delivery_jobs.event_key,':',3) AND i.email=v.value
                    AND i.expires_at>now() AND i.revoked_at IS NULL AND i.accepted_at IS NULL
                    AND inviter.active AND inviter.role='admin'
                ))
            ) THEN 0
          WHEN $1::text='account-receipt' AND company_id IS NULL
            AND status IN ('queued','uncertain') THEN 0
          WHEN ${eligibleAccountSend} THEN 1
          ELSE 2
        END,(event_key LIKE 'enrollment:%'),next_at,created_at,id FOR UPDATE SKIP LOCKED LIMIT 1
      )
      UPDATE delivery_jobs j SET status='processing',next_at=now()+interval '10 minutes',
        approval_receipt_started_at=CASE
          WHEN ${isApprovalNotice} AND j.managed_phase IN ('unknown','receipted')
          THEN COALESCE(j.approval_receipt_started_at,clock_timestamp())
          ELSE j.approval_receipt_started_at END,
        comment_notice_receipt_only=j.comment_notice_receipt_only OR (
          j.event_key LIKE 'report-comment:%' AND j.managed_phase IS NOT DISTINCT FROM 'unknown'
          AND (due.status='uncertain' OR NOT (j.${recentCommentNotice}))
        )
      FROM due WHERE j.id=due.id
      RETURNING j.*,due.status AS prior_status,j.next_at::text AS claim_until,j.created_at::text AS created_at_exact,
        (SELECT name FROM companies WHERE id=j.company_id) AS company_name,
        (SELECT logo_version FROM companies WHERE id=j.company_id) AS logo_version
    `,[preference])).rows[0]);
    if (!job) break;
    let result: Delivery | null;
    try {
      result=await deliver(job,transport);
    } catch {
      result={status:'uncertain',detail:'Neander Expense Management could not read or finalize the queued request'};
    }
    if (!result) continue;
    let delivery = result;
    const finalized = await transaction(async client => {
      if (delivery.status==='cancelled' && job.company_id && isCommentNotice(job.event_key)) {
        // Comment writers take an exclusive company lock before adding coverage.
        // Hold the shared lock from the last eligibility check through cancellation.
        await client.query('SELECT id FROM companies WHERE id=$1 FOR SHARE',[job.company_id]);
        if (!await ineligibleEmailReason(client,job,unseal(job.payload))) {
          delivery={status:'retry',detail:'Comment notification is eligible again',retryAfterSeconds:0};
        }
      }
      const delay = delivery.retryAfterSeconds ?? (delivery.status==='queued' ? 60 : delivery.status==='uncertain' ? 300 : 120*2**job.attempts);
      const updated=await client.query(`
        UPDATE delivery_jobs SET status=$3,last_error=$4,provider_id=$5,
          managed_phase=CASE WHEN $8 THEN $9 ELSE COALESCE($6,managed_phase) END,
          managed_request=CASE WHEN $8 THEN $11 ELSE managed_request END,
          approval_receipt_started_at=CASE
            WHEN ($8 AND ($9 IS NULL OR $9='prepared')) OR $6='prepared' THEN NULL
            ELSE approval_receipt_started_at END,
          attempts=CASE WHEN $8 THEN $10 ELSE attempts END,
          next_at=now()+$7::int*interval '1 second'
        WHERE id=$1 AND status='processing' AND next_at=$2::timestamptz
        RETURNING attempts
      `,[job.id,job.claim_until,delivery.status,delivery.detail,delivery.providerId??null,delivery.phase??null,
        delay,delivery.releaseReservation??false,job.managed_phase,job.attempts,job.managed_request]);
      if (!updated.rowCount) return false;
      if (delivery.releaseReservation || delivery.status!==job.prior_status || updated.rows[0].attempts!==job.attempts) {
        await attempt(client,job.id,delivery);
      }
      return true;
    });
    if (finalized) processed++;
  }
  return {processed};
}

async function queueDueReminders(max:number) {
  return transaction(async client=>{
    // Use one report and membership snapshot for the title and recipients.
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    if(!(await client.query("SELECT pg_try_advisory_xact_lock(hashtext('claim-due-reminders')) AS locked")).rows[0].locked)return {queued:0};
    // Legacy transaction timestamps can precede the revision they observed.
    const unsentLegacyJob=`(j.managed_phase IS NOT DISTINCT FROM 'prepared' OR (j.managed_phase IS NULL AND j.attempts=0))
      AND j.provider_id IS NULL AND j.status IN ('pending','retry','failed','cancelled','disabled','not_configured')`;
    const restored=await client.query<{
      id:string;payload:string;title:string;report_id:string;due_date:string;
      event_key:string;company_name:string;logo_version:string|null;managed_phase:Phase|null;
    }>(`
        SELECT j.id,j.payload,j.event_key,j.managed_phase,c.name AS company_name,c.logo_version,r.title,r.id AS report_id,r.due_date::text
        FROM delivery_jobs j
        JOIN expense_reports r ON r.company_id=j.company_id AND r.id::text=split_part(j.event_key,':',2)
        JOIN companies c ON c.id=r.company_id AND c.restored_from IS NULL
        WHERE j.status='cancelled' AND j.last_error=$1 AND j.attempts<5
          AND j.provider_id IS NULL AND (j.managed_phase='prepared' OR (j.managed_phase IS NULL AND j.attempts=0))
          AND r.state IN ('submitted','manager_review','finance_review','changes_requested') AND r.due_date<=current_date+7
          AND j.event_key LIKE 'report-due:' || r.id::text || ':' || r.due_date::text || ':' || (${reminderDays})::text || ':%'
          AND (
            split_part(j.event_key,':',5)='r' || r.revision
            OR (split_part(j.event_key,':',5)!~'^r[1-9][0-9]{0,8}$' AND ${legacyFirstRevisionAt('j.created_at')})
          )
        ORDER BY r.due_date,j.id LIMIT $2 FOR UPDATE OF j SKIP LOCKED
    `,[reminderDateChanged,max]);
    let queued=0;
    for(const job of restored.rows){
      let message:Message;
      try { message=unseal(job.payload); }
      catch { continue; }
      const updated={...message,text:reminderText(job.title,job.due_date,job.report_id)};
      const prepared=job.managed_phase==='prepared' ? sealRequest(JSON.stringify({
        to:[updated.to],subject:updated.subject,
        ...renderEmail({...updated,kind:emailKindForEvent(updated,job.event_key),company:job.company_name,logo:emailLogo(job.logo_version)}),
      })) : null;
      await client.query(`UPDATE delivery_jobs
        SET status='pending',next_at=now(),last_error=NULL,payload=$2,managed_request=$3
        WHERE id=$1`,[job.id,seal(updated),prepared]);
      queued++;
    }
    const reports=(await client.query(`
      SELECT r.id,r.company_id,r.revision,r.title,r.due_date::text,${reminderDays} AS threshold_days,
        d.report_revision=0 AS legacy
      FROM expense_reports r
      JOIN companies c ON c.id=r.company_id AND c.restored_from IS NULL
      LEFT JOIN report_due_reminders d ON d.company_id=r.company_id AND d.report_id=r.id
        AND d.due_date=r.due_date AND d.reminder_days=${reminderDays}
      WHERE r.state IN ('submitted','manager_review','finance_review','changes_requested') AND r.due_date<=current_date+7
        AND (d.report_revision IS NULL OR (d.report_revision>0 AND d.report_revision<r.revision)
          OR (d.report_revision=0 AND EXISTS (SELECT 1 FROM report_revisions rev
            WHERE rev.company_id=r.company_id AND rev.report_id=r.id AND rev.revision=r.revision)))
      ORDER BY r.due_date,r.id LIMIT $1`,[max])).rows;
    for(const report of reports){
      const threshold=Number(report.threshold_days);
      const prefix=`report-due:${report.id}:${report.due_date}:${threshold}:`;
      const kept=new Set<string>();
      if(report.legacy){
        // Leave the old marker intact until the entire recipient set is stable.
        const {rows}=await client.query<{email:string;status:string;payload:string;possible_delivery:boolean;stable_revision:boolean;total:number}>(`
          WITH matching AS (
            SELECT id FROM delivery_jobs WHERE company_id=$1 AND starts_with(event_key,$2)
              AND split_part(event_key,':',5)!~'^r[1-9][0-9]{0,8}$'
          )
          SELECT lower(substring(j.event_key from length($2)+1)) AS email,j.status,j.payload,
            NOT (${unsentLegacyJob}) AS possible_delivery,
            ${legacyFirstRevisionAt('j.created_at')} AS stable_revision,
            (SELECT count(*)::int FROM matching) AS total
          FROM delivery_jobs j JOIN matching m ON m.id=j.id
          JOIN expense_reports r ON r.company_id=j.company_id AND r.id=$3
          FOR UPDATE OF j SKIP LOCKED`,[report.company_id,prefix,report.id]);
        if(!rows.length && (await client.query(
          `SELECT 1 FROM delivery_jobs WHERE company_id=$1 AND starts_with(event_key,$2)
             AND split_part(event_key,':',5)!~'^r[1-9][0-9]{0,8}$' LIMIT 1`,[report.company_id,prefix],
        )).rowCount)continue;
        if(rows.length && (rows.length!==rows[0].total||rows.some(row=>row.status==='processing')))continue;
        for(const row of rows){
          if(row.possible_delivery){kept.add(row.email);continue;}
          if(!row.stable_revision)continue;
          try {
            const message=unseal(row.payload);
            if(message.to.toLowerCase()===row.email&&message.subject===reminderSubject+report.title)kept.add(row.email);
          } catch { /* A damaged legacy payload cannot suppress a current reminder. */ }
        }
      }
      const inserted=await client.query(`INSERT INTO report_due_reminders(company_id,report_id,due_date,reminder_days,report_revision)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(company_id,report_id,due_date,reminder_days) DO UPDATE SET report_revision=EXCLUDED.report_revision
        WHERE report_due_reminders.report_revision<EXCLUDED.report_revision RETURNING report_id`,[report.company_id,report.id,report.due_date,threshold,report.revision]);
      if(!inserted.rowCount)continue;
      const recipients=(await client.query(`SELECT DISTINCT m.id,u.email ${reminderRecipients}`,[report.company_id,report.id])).rows;
      for(const recipient of recipients){
        const email=String(recipient.email);
        if(kept.has(email.toLowerCase()))continue;
        await queueEmail({report:{id:report.id,recipientId:recipient.id},to:email,subject:reminderSubject+report.title,text:reminderText(report.title,report.due_date,report.id)},`${prefix}r${report.revision}:${email}`,client,report.company_id);
        queued++;
      }
    }
    return {queued};
  }).catch(error=>{
    if(error?.code==='40001')return {queued:0}; // A concurrent worker changed a legacy row; the next tick can rescan it.
    throw error;
  });
}
async function pruneRequestLimits() {
  try {
    await transaction(async client => {
      await client.query("SET LOCAL statement_timeout = '1s'");
      // Each minute can admit up to 3,200 new authentication recipient buckets.
      await client.query(`
        WITH expired AS (
          SELECT key FROM request_limits
          WHERE expires_at < now()
          LIMIT 4096 FOR UPDATE SKIP LOCKED
        )
        DELETE FROM request_limits AS limits USING expired
        WHERE limits.key = expired.key
      `);
    });
  } catch {
    console.warn('Could not prune expired request limits.');
  }
}

export async function runTick() {
  const cleanup=pruneRequestLimits();
  const delivery=await runJobs();
  const due=await queueDueReminders(200);
  const ocr=await runOcrJobs();
  await cleanup;
  return {...delivery,...due,...ocr};
}

async function classifyLegacyAccountMail() {
  await transaction(async client => {
    const {rows} = await client.query<{id:string;event_key:string;payload:string}>(`
      SELECT id,event_key,payload FROM delivery_jobs
      WHERE company_id IS NULL AND event_key~'^[0-9a-f]{64}$' AND payload<>''
        AND created_at>now()-interval '1 hour'
        AND status IN ('pending','retry','not_configured','disabled')
      ORDER BY created_at,id LIMIT 250 FOR UPDATE SKIP LOCKED
    `);
    for (const job of rows) {
      let identifier;
      try { identifier=unseal(job.payload).resetIdentifier; }
      catch { /* Leave unreadable data for the usual worker failure handling. */ }
      const key=identifier&&/^[A-Za-z0-9_-]{43}$/.test(identifier) ? 'reset:'+identifier : 'legacy:'+job.event_key;
      // The gateway uses the job ID, so a replay continues with the same idempotency key and payload.
      await client.query('UPDATE delivery_jobs SET event_key=$2 WHERE id=$1',[job.id,key]);
    }
  });
}

export async function runManagedTick() {
  // Independent bounded batches fit within the function callback window.
  // Database claims and leases deduplicate work across overlapping invocations.
  await classifyLegacyAccountMail();
  const [,due,...delivery]=await Promise.all([
    Promise.all([pruneRequestLimits(),refreshSignupPublisher()]),queueDueReminders(20),
    runJobs(undefined,2,'account-receipt'),
    runJobs(undefined,2,'account-reset'),
    runJobs(undefined,2,'account-enrollment'),
    runJobs(undefined,2),
  ]);
  return {...due,processed:delivery.reduce((sum,batch)=>sum+batch.processed,0)};
}
