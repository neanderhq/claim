export type Role = 'admin' | 'finance' | 'manager' | 'employee';
export type ClaimRecord = { employeeId: string; managerId?: string; companyId: string; status: string };

export function canViewClaim(role: Role, actorId: string, claim: ClaimRecord): boolean {
  if (role === 'admin' || role === 'finance') return true;
  if (role === 'manager') return claim.managerId === actorId;
  return claim.employeeId === actorId;
}

export function canExport(role: Role): boolean { return role === 'finance' || role === 'admin'; }
export function canApprove(role: Role, actorId: string, claim: ClaimRecord): boolean {
  return role === 'manager' && claim.managerId === actorId || role === 'finance' && claim.employeeId !== actorId;
}
