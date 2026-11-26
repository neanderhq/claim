import type { PoolClient } from 'pg';
import { HttpError } from './http';

export async function assertWritable(c:PoolClient,companyId:string){
 const restored=(await c.query('SELECT restored_from FROM companies WHERE id=$1',[companyId])).rows[0]?.restored_from;
 if(restored)throw new HttpError(409,'Restored copies are read-only');
}
