export type ReportStatus = 'draft' | 'submitted' | 'manager_review' | 'finance_review' | 'changes_requested' | 'approved' | 'exported' | 'archived';
export type ReportAction = 'submit' | 'manager_approve' | 'finance_approve' | 'request_changes' | 'withdraw' | 'export' | 'archive';

const transitions: Record<string, ReportStatus> = {
  'draft:submit': 'submitted',
  'changes_requested:submit': 'submitted',
  'submitted:manager_approve': 'finance_review',
  'manager_review:manager_approve': 'finance_review',
  'finance_review:finance_approve': 'approved',
  'approved:export': 'exported',
  'exported:archive': 'archived',
  'approved:revise': 'changes_requested',
  'exported:revise': 'changes_requested',
  'submitted:request_changes': 'changes_requested',
  'manager_review:request_changes': 'changes_requested',
  'finance_review:request_changes': 'changes_requested',
  'submitted:withdraw': 'draft',
  'manager_review:withdraw': 'draft',
  'finance_review:withdraw': 'draft',
};

export function nextReportStatus(status: ReportStatus, action: ReportAction): ReportStatus {
  const next = transitions[`${status}:${action}`];
  if (!next) throw new Error(`Invalid report transition: ${status} -> ${action}`);
  return next;
}

export function canApproveReport(input: { actorRole: string; actorId: string; ownerId: string; status: ReportStatus; assignedManagerId?: string | null; revisionVersion: number; expectedVersion: number }): boolean {
  if (input.revisionVersion !== input.expectedVersion || input.actorId === input.ownerId) return false;
  if (input.actorRole === 'manager') return input.status === 'submitted' || input.status === 'manager_review' ? input.assignedManagerId === input.actorId : false;
  if (input.actorRole === 'finance' || input.actorRole === 'admin') return input.status === 'finance_review';
  return false;
}
