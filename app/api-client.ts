export class ApiError extends Error { constructor(message:string,public status:number) { super(message); } }
export async function api(path:string, body?:unknown, company?:string) {
  const response = await fetch(path,{ method:body === undefined ? 'GET':'POST',headers:{ 'Content-Type':'application/json',...(company ? { 'x-claim-company':company }: {}) }, ...(body === undefined ? {} : { body:JSON.stringify(body) }) });
  const result = await response.json();
  if (!response.ok) throw new ApiError(typeof result.error === 'string' ? result.error : result.message || result.error?.message || 'Neander Expense Management could not complete this request.',response.status);
  return result;
}
