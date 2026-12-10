export const reportVisibility = (memberId: string, role: string, approvalAccess: 'historical' | 'current' = 'historical') =>
  `(r.owner_id=${memberId} OR ${role} IN ('admin','finance') OR EXISTS (
    SELECT 1 FROM report_approvals ap
    WHERE ap.company_id=r.company_id AND ap.report_id=r.id AND ap.approver_id=${memberId}
    ${approvalAccess==='current' ? `AND ap.revision=r.revision AND ap.decision NOT IN ('reassigned','revoked') AND ${role} IN ('admin',ap.stage)` : ''}
  ) OR (${role}='manager' AND EXISTS (
    SELECT 1 FROM team_members mine
    JOIN team_members theirs ON theirs.company_id=mine.company_id AND theirs.team_id=mine.team_id
    JOIN teams t ON t.company_id=mine.company_id AND t.id=mine.team_id
    WHERE mine.company_id=r.company_id AND mine.member_id=${memberId}
      AND mine.manager AND theirs.member_id=r.owner_id AND t.active
  )))`;
