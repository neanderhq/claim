import type { PoolClient } from 'pg';

const reviewingRoles = "('admin','manager','finance')";

// A draft belongs to its owner alone until it is sent. A withdrawn report is private again.
// A report returned for changes or corrected by finance stays with the people who already saw it.
const sentBefore = `(r.revision>0 AND NOT EXISTS (
  SELECT 1 FROM report_audit_links taken WHERE taken.company_id=r.company_id AND taken.report_id=r.id
    AND taken.action='withdraw' AND taken.to_revision=r.revision
))`;
/** The owner asked for a reason and it is still needed. `detail` holds the member who was asked. */
export function openReasonRequest(memberId?: string) {
  return `EXISTS (
    SELECT 1 FROM report_audit_links asked WHERE r.state='draft' AND asked.company_id=r.company_id AND asked.report_id=r.id
      AND asked.action='reason_requested' AND asked.to_revision=r.revision
      ${memberId ? `AND asked.detail=${memberId}::text` : ''}
      AND NOT EXISTS (
        SELECT 1 FROM report_audit_links closed WHERE closed.company_id=asked.company_id AND closed.report_id=asked.report_id
          AND closed.action='reason_settled' AND closed.detail=asked.id::text
      )
  )`;
}

export function reportVisibility(memberId: string, role: string) {
  return `(r.owner_id=${memberId} OR ${reviewerAssignment(memberId,role)}
    OR (${role} IN ${reviewingRoles} AND ${openReasonRequest(memberId)})
    OR ((r.state<>'draft' OR ${sentBefore} OR ${openReasonRequest()}) AND (${role} IN ('admin','finance')
      OR (${role}='manager' AND EXISTS (
        SELECT 1 FROM team_members mine
        JOIN team_members theirs ON theirs.company_id=mine.company_id AND theirs.team_id=mine.team_id
        JOIN teams t ON t.company_id=mine.company_id AND t.id=mine.team_id
        WHERE mine.company_id=r.company_id AND mine.member_id=${memberId} AND mine.manager
          AND theirs.member_id=r.owner_id AND t.active
      )))))`;
}

export function reviewerAssignment(memberId: string, role: string, pendingOnly = false) {
  return `EXISTS (
    SELECT 1 FROM report_approvals ap
    WHERE r.state<>'draft' AND ap.company_id=r.company_id AND ap.report_id=r.id AND ap.revision=r.revision
      AND ap.approver_id=${memberId} AND ${role} IN ${reviewingRoles}
      AND ${pendingOnly ? "ap.decision='pending'" : "ap.decision NOT IN ('reassigned','revoked')"}
  )`;
}

// Who comes first for a step. Somebody other than the owner always goes before the owner, and for finance
// somebody other than the first approver goes before that approver. A small company runs out of people, never of steps.
const rank = (stage: 'manager'|'finance', id: string, role: string) => stage==='manager'
  ? `CASE WHEN ${id}=r.owner_id THEN 9
      WHEN ${role}='manager' AND EXISTS (
        SELECT 1 FROM team_members mine JOIN team_members lead ON lead.company_id=mine.company_id AND lead.team_id=mine.team_id AND lead.manager
        JOIN teams t ON t.company_id=lead.company_id AND t.id=lead.team_id AND t.active
        WHERE mine.company_id=r.company_id AND mine.member_id=r.owner_id AND lead.member_id=${id}
      ) THEN 1 WHEN ${role}='admin' THEN 2 WHEN ${role}='manager' THEN 3 ELSE 4 END`
  : `CASE WHEN ${id}=r.owner_id THEN 9
      WHEN EXISTS (
        SELECT 1 FROM report_approvals first WHERE first.company_id=r.company_id AND first.report_id=r.id AND first.revision=r.revision
          AND first.stage='manager' AND first.decision='approved' AND first.approver_id=${id}
      ) THEN 8 WHEN ${role}='finance' THEN 1 WHEN ${role}='admin' THEN 2 ELSE 3 END`;

/** May this member decide the finance step now? The one it was passed to may, and otherwise everybody who comes first. */
export function financeReviewer(memberId: string, role: string) {
  const own = rank('finance',memberId,role);
  return `(r.state='finance_review' AND ${role} IN ${reviewingRoles}
    AND EXISTS (SELECT 1 FROM report_approvals open WHERE open.company_id=r.company_id AND open.report_id=r.id AND open.revision=r.revision
      AND open.stage='finance' AND open.decision='pending')
    AND ((${own}<8 AND ${reviewerAssignment(memberId,role,true)})
      OR ${own} = (SELECT min(${rank('finance','other.id','other.role')}) FROM memberships other
        WHERE other.company_id=r.company_id AND other.active AND other.role IN ${reviewingRoles})))`;
}
/** The first step has one reviewer. The owner may be that person only while there is nobody else. */
export function managerReviewer(memberId: string, role: string) {
  return `(r.state IN ('submitted','manager_review') AND ${reviewerAssignment(memberId,role,true)}
    AND (r.owner_id<>${memberId} OR ${onlyReviewer(memberId)}))`;
}
export function onlyReviewer(memberId: string) {
  return `NOT EXISTS (SELECT 1 FROM memberships other WHERE other.company_id=r.company_id AND other.active
    AND other.role IN ${reviewingRoles} AND other.id<>${memberId})`;
}
/** A waiting step whose reviewer left, no longer has a reviewing role, or is an owner who is not alone any more. An administrator passes it on. */
export const reviewerMissing = `(r.state IN ('submitted','manager_review') AND EXISTS (
  SELECT 1 FROM report_approvals ap JOIN memberships gone ON gone.company_id=ap.company_id AND gone.id=ap.approver_id
  WHERE ap.company_id=r.company_id AND ap.report_id=r.id AND ap.revision=r.revision AND ap.stage='manager' AND ap.decision='pending'
    AND (NOT gone.active OR gone.role NOT IN ${reviewingRoles} OR (gone.id=r.owner_id AND NOT ${onlyReviewer('gone.id')}))
))`;

/** What this member can do something about now. */
export function waitingFor(memberId: string, role: string) {
  return `(${managerReviewer(memberId,role)} OR ${financeReviewer(memberId,role)}
    OR (${role}='admin' AND ${reviewerMissing})
    OR (${role} IN ${reviewingRoles} AND r.owner_id<>${memberId} AND ${openReasonRequest()}))`;
}

export type Reviewer = { id: string; name: string; email: string; role: string; rank: number };
/** The people who can take this step, best first. They are of one kind: the owner is there only when nobody else is. */
export async function reviewersFor(client: PoolClient, companyId: string, reportId: string, stage: 'manager'|'finance'): Promise<Reviewer[]> {
  const {rows} = await client.query<Reviewer>(`
    SELECT m.id,u.name,u.email,m.role,${rank(stage,'m.id','m.role')} AS rank
    FROM expense_reports r JOIN memberships m ON m.company_id=r.company_id JOIN auth_user u ON u.id=m.user_id
    WHERE r.company_id=$1 AND r.id=$2 AND m.active AND m.role IN ${reviewingRoles}
    ORDER BY rank,m.id`,[companyId,reportId]);
  const usual = rows.filter(row => row.rank <= (stage==='manager' ? 3 : 2));
  return usual.length ? usual : rows.filter(row => row.rank===rows[0].rank);
}
