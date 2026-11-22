import { currentUser, requireRole, requireUser } from '../../../lib/auth';
import { all, run, now } from '../../../lib/db';
import { body, errorResponse } from '../../../lib/http';
import { id } from '../../../lib/ids';
const tables={teams:'teams',categories:'categories',cost_centers:'cost_centers'} as const;
type Resource=keyof typeof tables;
function resource(value:string):Resource{if(!(value in tables))throw new Error('Invalid catalog resource');return value as Resource;}
export async function GET(request:Request){try{const user=requireRole(requireUser(await currentUser()),['admin','finance','manager','employee']);const key=resource(new URL(request.url).searchParams.get('resource')||'categories');const activeClause = key === 'teams' ? '1=1' : 'active=1'; return Response.json({resource:key,items:all(`SELECT * FROM ${tables[key]} WHERE company_id=? AND ${activeClause} ORDER BY name`,[user.company_id])});}catch(error){return errorResponse(error);}}
export async function POST(request:Request){try{const user=requireRole(requireUser(await currentUser()),['admin']);const input=await body(request);const key=resource(String(input.resource||''));const name=String(input.name||'').trim();if(!name)throw new Error('Name is required');const table=tables[key];const itemId=id(key.slice(0,-1)); if (key === 'teams') run(`INSERT INTO ${table}(id,company_id,name,created_at) VALUES(?,?,?,?)`,[itemId,user.company_id,name,now()]); else run(`INSERT INTO ${table}(id,company_id,name,active) VALUES(?,?,?,1)`,[itemId,user.company_id,name]);return Response.json({id:itemId,name},{status:201});}catch(error){return errorResponse(error);}}
