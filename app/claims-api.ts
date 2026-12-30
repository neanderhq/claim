import type { Report } from './report-parts';
export type Named={id:string;name:string};
export type Line={id:string;merchant:string;expense_date:string|null;category_id:string|null;purpose:string;billable:boolean;cost_center_id:string|null;notes:string;original_amount:string|null;original_minor:string|null;original_currency:string;company_minor:string|null;company_currency:string;rate:string|null;rate_date:string|null;rounding:string;entered_by:string};
export type Candidate={value:string|null;confidence:number;state:string;source:string};
export type Receipt={id:string;line_id:string;filename:string;mime:string;sha256:string;size:number;status:string;attempts:number;last_error:string|null;evidence:boolean;result:Record<string,Candidate>|null};
export type Exception={lineId:string;type:string;severity:string;message:string;evidence:string;overridable:boolean;here?:boolean;decision?:{reason:string;actor_name?:string|null}};
export type Comment={id:string;author:string;author_id:string;body:string|null;removed_at:string|null;created_at:string;canManage:boolean;edited:boolean};
export type Approval={id:string;approver_id:string;stage:string;decision:string;active:boolean;reason?:string|null;approver_name:string;decided_at?:string|null};
export type Reviewer={id:string;name:string;role:string};
export type FinanceExport={id:string;version:number};
export type Detail={financeExports?:FinanceExport[];report:Report;lines:Line[];receipts:Receipt[];removedReceipts:{id:string;filename:string;created_at:string}[];comments:Comment[];olderCommentsBefore:string|null;approvals:Approval[];exceptions:Exception[];totalMinor:string;totalIncomplete:boolean;isOwner:boolean;canEdit:boolean;canDelete:boolean;canOverride:boolean;reasonAsked:boolean;canAskReason:boolean;canReassign:boolean;reviewers:Reviewer[];canDecide:boolean;canStartReview:boolean;canExport:boolean;canCorrect:boolean;canArchive:boolean;canRestore:boolean};
export type Listing={reports:Report[];categories:Named[];costCenters:Named[];company:{currency:string;name:string};count:number;pages:number;waitingForMeCount:number;statusTotals:{state:string;currency:string;count:number;total_minor:string;incomplete:boolean}[]};
export type Save=(body:Record<string,unknown>,onSaved?:()=>void)=>Promise<boolean>;

export class ClaimApiError extends Error {
 constructor(public status:number,message:string,public access?:string){super(message);}
}
export async function claimsApi(company:string,member:string,query='',body?:unknown){
 const signal=AbortSignal.timeout(body?15000:8000);
 const response=await fetch('/api/claims'+query,{
  method:body?'POST':'GET',
  headers:{'Content-Type':'application/json','x-claim-company':company,'x-claim-member':member},
  signal,
  ...(body?{body:JSON.stringify(body)}:{}),
 });
 if(!response.ok){
  const result=await response.json().catch(()=>null);
  throw new ClaimApiError(response.status,result?.error||'Neander Expense Management could not complete this request.',result?.access);
 }
 return response.json().catch(error=>{signal.throwIfAborted();throw error;});
}
export function isConnectionError(error:unknown){
 return error instanceof Error && (error.name==='TypeError'||error.name==='TimeoutError'||error.name==='AbortError');
}
export function requestFeedback(error:unknown){
 if(error instanceof ClaimApiError)return error.message;
 if(isConnectionError(error)){
  return 'Could not connect to Neander Expense Management. Check your connection and try again.';
 }
 return 'Neander Expense Management could not complete this request. Try again.';
}
