// Keep database acceptance isolated from the verifier's application database.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
const raw=process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL || process.env.TEST_DATABASE_URL;
if(!raw)throw new Error('Set TEST_DATABASE_URL to a disposable loopback PostgreSQL service; app/database acceptance never skips.');
const base=new URL(raw);
if(!['127.0.0.1','localhost','[::1]'].includes(base.hostname)||base.search||base.hash)throw new Error('Tests require an explicitly disposable loopback PostgreSQL service without connection overrides.');
const name='claim_test_template_'+randomBytes(6).toString('hex');
const target=new URL(base);target.pathname='/'+name;
const adminURL=new URL(base);adminURL.pathname='/postgres';
const admin=new Pool({connectionString:adminURL.href});
const env={...process.env,TEST_DATABASE_URL:target.href,BETTER_AUTH_URL:'http://127.0.0.1:3000',RESEND_API_KEY:'',EMAIL_DISPATCH_ENABLED:'0',IN_PROCESS_SCHEDULER:'0'};
delete env.DATABASE_URL;
function run(args){const child=spawnSync('pnpm',args,{env,stdio:'inherit'});if(child.status!==0)throw new Error('Claim checks failed: '+args.join(' '));}
try {run(['test:unit']);run(['test:database']);}
finally {try {await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);}finally{await admin.end();}}
