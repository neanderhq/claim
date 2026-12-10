export function reviewerAssignment(memberId: string, role: string, pendingOnly = false) {
  return `EXISTS (
    SELECT 1 FROM report_approvals ap
    WHERE r.state<>'draft' AND ap.company_id=r.company_id AND ap.report_id=r.id AND ap.revision=r.revision
      AND ap.approver_id=${memberId}
      AND (${role}='admin' OR (${role}='manager' AND ap.stage='manager') OR (${role}='finance' AND ap.stage='finance'))
      AND ${pendingOnly ? "ap.decision='pending'" : "ap.decision NOT IN ('reassigned','revoked')"}
  )`;
}
