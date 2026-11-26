export type ClaimStatus = 'draft' | 'submitted' | 'manager_review' | 'finance_review' | 'changes_requested' | 'approved' | 'exported' | 'archived';
const transitions: Record<ClaimStatus, ClaimStatus[]> = {
  draft: ['submitted'], submitted: ['manager_review', 'changes_requested'], manager_review: ['finance_review', 'changes_requested'],
  finance_review: ['approved', 'changes_requested'], changes_requested: ['draft', 'submitted'], approved: ['exported', 'archived'],
  exported: ['archived'], archived: ['approved', 'exported']
};

export function canTransition(from: ClaimStatus, to: ClaimStatus): boolean { return transitions[from].includes(to); }
export function assertTransition(from: ClaimStatus, to: ClaimStatus): void { if (!canTransition(from, to)) throw new Error(`Invalid claim transition: ${from} -> ${to}`); }
export function approvalAllowed(actorId: string, submitterId: string, expectedRevision: number, currentRevision: number): { ok: boolean; reason?: string } {
  if (actorId === submitterId) return { ok: false, reason: 'Self-approval is not permitted' };
  if (expectedRevision !== currentRevision) return { ok: false, reason: 'Stale approval revision' };
  return { ok: true };
}
