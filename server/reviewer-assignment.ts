export function reportVisibility(memberId: string, role: string) {
  return `(r.owner_id=${memberId} OR ${role} IN ('admin','finance')
    OR ${reviewerAssignment(memberId,role)}
    OR (${role}='manager' AND EXISTS (
      SELECT 1 FROM team_members mine
      JOIN team_members theirs ON theirs.company_id=mine.company_id AND theirs.team_id=mine.team_id
      JOIN teams t ON t.company_id=mine.company_id AND t.id=mine.team_id
      WHERE mine.company_id=r.company_id AND mine.member_id=${memberId} AND mine.manager
        AND theirs.member_id=r.owner_id AND t.active
    )))`;
}

export function reviewerAssignment(memberId: string, role: string, pendingOnly = false) {
  return `EXISTS (
    SELECT 1 FROM report_approvals ap
    WHERE r.state<>'draft' AND ap.company_id=r.company_id AND ap.report_id=r.id AND ap.revision=r.revision
      AND ap.approver_id=${memberId}
      AND (${role}='admin' OR (${role}='manager' AND ap.stage='manager') OR (${role}='finance' AND ap.stage='finance'))
      AND ${pendingOnly ? "ap.decision='pending'" : "ap.decision NOT IN ('reassigned','revoked')"}
  )`;
}
