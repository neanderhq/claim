import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { verifyJWT, verifyPassword } from 'better-auth/crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import { getPasswordEnrollmentPool, getPasswordMutationPool, getPasswordResetPool, getPasswordSignInPool, query } from '../db/client';
import { safeNextPath } from '../app/next-path';
import { appOrigin } from './config';
import { queueEmail, unseal } from './email';
import { HttpError, IdentityLockBusy, limit, takeLimit } from './http';
import { enrollPassword, nativeUser, passwordSignIn, tenantAuth } from './managed-auth';
import { TenantPasswordEnrollmentNotStarted } from './tenant-password-enrollment';
import { transaction } from './transaction';
import { isSignupPublisher } from './signup-publisher';

const identityProvider='neander-identity';
const sessionCookie='claim-session';
const sessionSeconds=60*60*24*7;
const tokenAge=60*60*1000;
type Profile={id:string;name:string;email:string;email_verified:boolean;uid:string|null;legacy_password:string|null;password_version:string|null};
const digest=(value:string)=>createHash('sha256').update(value).digest('base64url');
const wireUser=(p:Pick<Profile,'id'|'name'|'email'|'email_verified'>)=>({id:p.id,name:p.name,email:p.email,emailVerified:p.email_verified});
const publicLimits=new Map([
  ['sign-in/email',5], ['sign-up/email',5], ['request-password-reset',3], ['reset-password',40],
]);
const sessionActions=new Set(['send-verification-email','sign-out','revoke-session','change-password']);

function edgeRequester(request:Request) {
  const secret=process.env.CLAIM_EDGE_REQUESTER_SECRET;
  if(!secret&&process.env.NODE_ENV==='production')throw new HttpError(503,'Claim account services are not configured yet.');
  if(!secret)return;
  if(secret.length<32)throw new HttpError(503,'Claim account services are not configured yet.');
  const invalidSignal=new HttpError(403,'Open Claim from its configured address and try again.');
  // The edge overwrites this header with a stable requester ID and an epoch-second timestamp signed with a dedicated key.
  const signal=request.headers.get('x-claim-edge-requester')?.match(/^(\d{10})\.([a-f0-9]{64})\.([a-f0-9]{64})$/);
  if(!signal)throw invalidSignal;
  const [,timestamp,requester,signature]=signal;
  if(Math.abs(Date.now()-Number(timestamp)*1000)>60_000)throw invalidSignal;
  const expected=createHmac('sha256',secret).update(`${timestamp}.${requester}`).digest();
  if(!timingSafeEqual(expected,Buffer.from(signature,'hex')))throw invalidSignal;
  return requester;
}

// Keep public identity requests from queuing for shared database connections.
const activeIdentityCalls={signIn:0,enrollment:0,priorityEnrollment:0};
const pendingSignIns=new Set<string>();
async function withPublicIdentity(lane:keyof typeof activeIdentityCalls,work:()=>Promise<Response>,mailbox?:string) {
  const limit=lane==='signIn'?4:1;
  if(activeIdentityCalls[lane]>=limit||(mailbox&&pendingSignIns.has(mailbox)))
    throw new HttpError(429,'Too many account requests. Try again shortly.');
  activeIdentityCalls[lane]++;
  if(mailbox)pendingSignIns.add(mailbox);
  try {return await work();}
  finally {
    activeIdentityCalls[lane]--;
    if(mailbox)pendingSignIns.delete(mailbox);
  }
}

// Existing reset links have no version until the account first changes its password.
export const resetVersionMatches=`split_part(v.id, ':', 2)=COALESCE((
  SELECT value FROM auth_verification WHERE identifier='password-version:'||v.value
),'')`;
// Signup records contain an email, while reset records contain the account ID.
// The recovery guard can keep the same proof active after that proof advanced the version.
export const enrollmentVersionMatches=`(split_part(v.id, ':', 2)=COALESCE((
  SELECT marker.value FROM auth_user account JOIN auth_verification marker
    ON marker.identifier='password-version:'||account.id WHERE lower(account.email)=v.value
),'') OR EXISTS (
  SELECT 1 FROM auth_verification guard WHERE guard.value=v.identifier AND guard.expires_at='infinity'
))`;

async function lockIdentity(client:PoolClient,email:string,wait=true) {
  const params=[email.toLowerCase()];
  if(wait) {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('claim-identity'),hashtext($1))",params);
    return;
  }
  const {rows:[identity]}=await client.query<{locked:boolean}>(
    "SELECT pg_try_advisory_xact_lock(hashtext('claim-identity'),hashtext($1)) AS locked",params,
  );
  if(!identity.locked)throw new IdentityLockBusy('This account is being updated. Try this link again shortly.');
}

export async function reservePasswordMutation(client:PoolClient,email:string) {
  const {rows:[reservation]}=await client.query<{locked:boolean}>(
    "SELECT pg_try_advisory_xact_lock(hashtext('claim-password-mutation'),hashtext($1)) AS locked",[email.toLowerCase()],
  );
  return reservation.locked;
}

async function retryIdentityLock<T>(work:()=>Promise<T>) {
  const deadline=performance.now()+10_000;
  let pause=25;
  for(;;) {
    try {return await work();}
    catch(error) {
      const remaining=deadline-performance.now();
      if(!(error instanceof IdentityLockBusy)||remaining<=0)throw error;
      await delay(Math.min(pause,remaining));
      pause=Math.min(pause*2,150);
    }
  }
}

async function withPasswordMutation<T>(email:string,work:(client:PoolClient)=>Promise<T>,
  pool=getPasswordMutationPool(),waitForReservation=false) {
  const attempt=async()=>{
    const client=await pool.connect().catch(()=>{
      throw new HttpError(503,'Claim account services are busy. Try again shortly.');
    });
    try {
      await client.query('BEGIN');
      if(!await reservePasswordMutation(client,email))
        throw new IdentityLockBusy('Your account credentials are already being updated. Try again shortly.');
      const result=await work(client);
      await client.query('COMMIT');
      return result;
    } catch(error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
  return waitForReservation ? retryIdentityLock(attempt) : attempt();
}

async function queuePasswordReset(email:string) {
  const deadline=Date.now()+8_000;
  let wait=25;
  for(;;) {
    const complete=await transaction(async client=>{
      if(!await reservePasswordMutation(client,email))return false;
      const p=await profile(email,client);
      // A mailbox cooldown limits new mail while leaving issued links usable.
      if(p&&await takeLimit(`auth:recovery-mail:${p.id}`,3,client))await issueLink(client,p,'reset-password','/reset-password');
      return true;
    });
    if(complete)return;
    const remaining=deadline-Date.now();
    if(remaining<=0)throw new HttpError(503,'Claim account services are busy. Try again shortly.');
    await delay(Math.min(wait,remaining));
    wait=Math.min(wait*2,250);
  }
}

async function advancePasswordVersion(client:PoolClient,id:string) {
  const identifier='password-version:'+id,version=randomUUID();
  const {rows:[existing]}=await client.query<{value:string}>(
    'SELECT value FROM auth_verification WHERE identifier=$1 FOR UPDATE',[identifier],
  );
  await client.query(`INSERT INTO auth_verification (id,identifier,value,expires_at)
    VALUES ($1,$2,$1,'infinity') ON CONFLICT (identifier) DO UPDATE SET value=EXCLUDED.value`,[version,identifier]);
  return {identifier,version,previous:existing?.value};
}

async function restorePasswordVersion(client:PoolClient,epoch:Awaited<ReturnType<typeof advancePasswordVersion>>) {
  if(epoch.previous===undefined) {
    await client.query('DELETE FROM auth_verification WHERE identifier=$1 AND value=$2',[epoch.identifier,epoch.version]);
  } else {
    await client.query('UPDATE auth_verification SET value=$3 WHERE identifier=$1 AND value=$2',
      [epoch.identifier,epoch.version,epoch.previous]);
  }
}

async function finishPasswordUpdate(
  epoch:Awaited<ReturnType<typeof advancePasswordVersion>>,
  update:()=>Promise<unknown>,finalize:(client:PoolClient)=>Promise<void>,revokeUid?:string,
  restoreRecovery?:(client:PoolClient)=>Promise<void>,
) {
  try {
    await update();
  } catch(error) {
    // Restore eligibility only when the client confirms it made no provider request.
    if(error instanceof TenantPasswordEnrollmentNotStarted) {
      await transaction(async client=>{
        await restorePasswordVersion(client,epoch);
        await restoreRecovery?.(client);
      });
      throw new HttpError(503,'Managed password enrollment is unavailable. Try this link again shortly.');
    }
    throw error;
  }
  let revocationFailure: {error:unknown}|undefined;
  if(revokeUid) {
    try {await tenantAuth().revokeRefreshTokens(revokeUid);}
    catch(error) {revocationFailure={error};}
  }
  await transaction(finalize);
  if(revocationFailure)throw revocationFailure.error;
}
export async function eligibleVersionedAccountLink(client:PoolClient,identifier:string,id:string) {
  return Boolean((await client.query(`SELECT id FROM auth_verification v
    WHERE identifier=$1 AND value=$2 AND expires_at>clock_timestamp() AND ${resetVersionMatches}`,[identifier,id])).rowCount);
}

function failedCredentials() {return new HttpError(401,'Sign in with the email and password for your Claim account.');}
function validPassword(value:unknown) {
  if(typeof value!=='string'||value.length<12||value.length>128)throw new HttpError(400,'Enter a password between 12 and 128 characters.');
  return value;
}
function validEmail(value:unknown) {
  const email=typeof value==='string'?value.trim().toLowerCase():'';
  if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new HttpError(400,'Enter a valid email address.');
  return email;
}
function redirectPath(value:unknown,fallback:string) {
  if(value===undefined||value==='')return fallback;
  try {
    const target=new URL(String(value),appOrigin());
    if(target.origin===appOrigin())return safeNextPath(target.pathname+target.search)||fallback;
  } catch {}
  throw new HttpError(403,'Open Claim from its configured address and try again.');
}

async function profile(email:string, client?:PoolClient):Promise<Profile|undefined>{
  const sql=`SELECT u.id,u.name,u.email,u.email_verified,n.account_id AS uid,l.password AS legacy_password,
     (SELECT value FROM auth_verification WHERE identifier='password-version:'||u.id) AS password_version
     FROM auth_user u
     LEFT JOIN auth_account n ON n.user_id=u.id AND n.provider_id=$2
     LEFT JOIN auth_account l ON l.user_id=u.id AND l.provider_id='credential'
     WHERE lower(u.email)=$1 ORDER BY n.id NULLS LAST LIMIT 1`;
  const params=[email,identityProvider];
  return (client?await client.query<Profile>(sql,params):await query<Profile>(sql,params)).rows[0];
}

const recoveryIdentifier=(id:string)=>digest('credential-recovery:'+id);
async function markRecovery(client:PoolClient,id:string,identifier:string) {
  // Commit this guard before contacting the provider. An ambiguous provider
  // response leaves the account recoverable by email with sign-in suspended.
  await client.query("INSERT INTO auth_verification (id,identifier,value,expires_at) VALUES ($1,$2,$3,'infinity') ON CONFLICT (identifier) DO UPDATE SET value=excluded.value",
    [randomUUID(),recoveryIdentifier(id),identifier]);
}
async function prepareRecovery(client:PoolClient,id:string,identifier:string) {
  await markRecovery(client,id,identifier);
  await client.query('DELETE FROM auth_session WHERE user_id=$1',[id]);
}
async function requirePreparedRecovery(client:PoolClient,id:string,identifier:string) {
  const pending=await client.query('SELECT id FROM auth_verification WHERE identifier=$1 AND value=$2',[recoveryIdentifier(id),identifier]);
  if(!pending.rowCount)throw new HttpError(409,'Another recovery attempt took precedence. Try your link again.');
}
async function finishRecovery(client:PoolClient,id:string) {
  await client.query('DELETE FROM auth_verification WHERE identifier=$1',[recoveryIdentifier(id)]);
}

async function linkProfile(client:PoolClient,id:string,uid:string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('claim-identity-uid'),hashtext($1))",[uid]);
  const linked=await client.query('SELECT user_id FROM auth_account WHERE provider_id=$1 AND account_id=$2',[identityProvider,uid]);
  if(linked.rowCount&&linked.rows[0].user_id!==id)throw new HttpError(409,'This identity already belongs to another Claim profile.');
  if(!linked.rowCount)await client.query('INSERT INTO auth_account (id,account_id,provider_id,user_id) VALUES ($1,$2,$3,$4)',[randomUUID(),uid,identityProvider,id]);
  await client.query("UPDATE auth_account SET password=NULL,updated_at=now() WHERE user_id=$1 AND provider_id='credential'",[id]);
}
function cookie(value:string,maxAge=sessionSeconds) {
  return `${sessionCookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${appOrigin().startsWith('https:')?'; Secure':''}`;
}
async function openSession(client:PoolClient,p:Pick<Profile,'id'|'name'|'email'|'email_verified'>,request:Request,nativeAuthenticatedAt?:Date) {
  const raw=randomBytes(32).toString('base64url'),id=randomUUID();
  await client.query("INSERT INTO auth_session (id,token,user_id,expires_at,created_at,user_agent) VALUES ($1,$2,$3,clock_timestamp()+interval '7 days',COALESCE($5::timestamptz,clock_timestamp()),$4)",
    [id,digest(raw),p.id,request.headers.get('user-agent')?.slice(0,500)||null,nativeAuthenticatedAt??null]);
  return Response.json({user:wireUser(p)}, {headers:{'Set-Cookie':cookie(raw)}});
}

export async function getSession(request:Request,beforeLookup?:(userId:string)=>Promise<void>) {
  const raw=request.headers.get('cookie')?.match(/(?:^|;\s*)claim-session=([\w-]{43})(?:;|$)/)?.[1];
  if(!raw)return null;
  const record=(await query<Profile&{session_id:string;started_at:Date;started_exact:string}>(`SELECT u.id,u.name,u.email,u.email_verified,n.account_id AS uid,s.id AS session_id,
      s.created_at AS started_at,s.created_at::text AS started_exact
    FROM auth_session s JOIN auth_user u ON u.id=s.user_id JOIN auth_account n ON n.user_id=u.id AND n.provider_id=$2
    WHERE s.token=$1 AND s.expires_at>now()`,[digest(raw),identityProvider])).rows[0];
  if(!record?.uid)return null;
  if((await query('SELECT 1 FROM auth_verification WHERE identifier=$1',[recoveryIdentifier(record.id)])).rowCount)return null;
  await beforeLookup?.(record.id);
  let tenantEmailVerified: boolean;
  try {
    const remote=await tenantAuth().getUser(record.uid);
    if(remote.disabled||remote.email?.toLowerCase()!==record.email.toLowerCase()||
      Date.parse(remote.tokensValidAfterTime??'')>record.started_at.getTime())return null;
    tenantEmailVerified=remote.emailVerified;
  } catch(error) {
    if((error as {code?:string}).code==='auth/user-not-found')return null;
    throw error;
  }
  const {rowCount:active}=await query(`SELECT 1 FROM auth_session
    WHERE id=$1 AND user_id=$2 AND created_at=$3::timestamptz AND expires_at>clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM auth_verification WHERE identifier=$4)`,
  [record.session_id,record.id,record.started_exact,recoveryIdentifier(record.id)]);
  if(!active)return null;
  return {user:wireUser(record),session:{id:record.session_id,token:record.session_id},uid:record.uid,startedExact:record.started_exact,tenantEmailVerified};
}

async function writeAccountLink(client:PoolClient,identifier:string,value:string,expiresAt:Date,accountId?:string,priority='') {
  await client.query(`INSERT INTO auth_verification (id,identifier,value,expires_at)
    VALUES ($1||':'||COALESCE((SELECT value FROM auth_verification WHERE identifier='password-version:'||$5),'')||$6,$2,$3,$4)`,
  [randomUUID(),identifier,value,expiresAt,accountId??null,priority]);
}

async function issueLink(client:PoolClient,p:Pick<Profile,'id'|'email'>,kind:'verify-email'|'reset-password',callback:string) {
  const token=randomBytes(32).toString('base64url');
  const identifier=digest(kind+':'+token);
  const expiry=new Date(Date.now()+tokenAge);
  const target=new URL(kind==='verify-email'?'/api/auth/verify-email':'/reset-password',appOrigin());
  target.searchParams.set('token',token);
  if(kind==='verify-email')target.searchParams.set('callbackURL',callback);
  await writeAccountLink(client,identifier,p.id,expiry,p.id);
  if(kind==='verify-email')await queueEmail({accountId:p.id,expiresAt:+expiry,verification:true,to:p.email,subject:'Verify your email · Claim',text:`Verify your email for Claim: ${target.href}`},'verification:'+identifier,client);
  else await queueEmail({accountId:p.id,expiresAt:+expiry,resetIdentifier:identifier,to:p.email,subject:'Reset your password · Claim',text:`Reset your Claim password (expires in one hour): ${target.href}`},'reset:'+identifier,client);
}
async function activeEnrollmentInvitation(email:string,next:string) {
  const destination=new URL(next,appOrigin());
  const token=destination.searchParams.get('token');
  if(destination.pathname!=='/invitation'||!token||!/^[a-f0-9]{64}$/.test(token))return;
  const hash=createHash('sha256').update(token).digest('hex');
  const result=await query<{id:string}>(`
    SELECT i.id FROM invitations i
    JOIN memberships m ON m.company_id=i.company_id AND m.id=i.invited_by
    WHERE i.token_hash=$1 AND i.email=$2 AND i.expires_at>now()
      AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND m.active AND m.role='admin'
  `,[hash,email]);
  return result.rows[0]?.id;
}

function enrollmentInvitation(payload:string) {
  try { return unseal(payload).enrollmentInvitationId; }
  catch { return undefined; }
}
async function enrollmentLink(client:PoolClient,email:string,next:string,{priority='',expiresBy=Infinity}={}) {
  const token=randomBytes(32).toString('base64url');
  const identifier=digest('complete-sign-up:'+token);
  const expiresAt=Math.min(Date.now()+tokenAge,expiresBy);
  const target=enrollmentTarget(token,next);
  const account=await profile(email,client);
  await writeAccountLink(client,identifier,email,new Date(expiresAt),account?.id,priority);
  return {target,identifier,expiresAt};
}
function enrollmentTarget(token:string,next:string) {
  const target=new URL('/sign-up',appOrigin());
  target.searchParams.set('token',token);
  target.searchParams.set('next',next);
  return target;
}
function invalidLink() {return new HttpError(400,'This link is invalid or expired. Request a new email.');}
function linkIdentifier(kind:string,token:unknown) {
  if(typeof token!=='string'||token.length>512)throw invalidLink();
  return digest(kind+':'+token);
}
async function readLink(client:PoolClient,identifier:string):Promise<string> {
  const found=(await client.query<{value:string}>('SELECT value FROM auth_verification WHERE identifier=$1 AND expires_at>clock_timestamp()',[identifier])).rows[0];
  if(!found)throw invalidLink();
  return found.value;
}
async function requireCurrentLink(client:PoolClient,identifier:string,accountId?:string) {
  const current=await client.query(`SELECT 1 FROM auth_verification v
    WHERE identifier=$1 AND expires_at>clock_timestamp() AND (split_part(v.id, ':', 2)=COALESCE((
      SELECT value FROM auth_verification WHERE identifier='password-version:'||$2
    ),'') OR EXISTS (SELECT 1 FROM auth_verification WHERE identifier=$3 AND value=$1))`,
  [identifier,accountId??null,accountId?recoveryIdentifier(accountId):null]);
  if(!current.rowCount)throw invalidLink();
}
async function consumeLink(client:PoolClient,identifier:string) {
  const result=await client.query('DELETE FROM auth_verification WHERE identifier=$1 AND expires_at>clock_timestamp()',[identifier]);
  if(!result.rowCount)throw invalidLink();
}
async function findEnrollment(token:unknown) {
  const result=await query<{identifier:string;email:string;user_id:string|null;proof_id:string}>(`SELECT v.identifier, COALESCE(lower(u.email),v.value) AS email, u.id AS user_id, v.id AS proof_id
    FROM auth_verification v LEFT JOIN auth_user u ON v.identifier=$2 AND u.id=v.value
    WHERE v.identifier IN ($1,$2) AND v.expires_at>clock_timestamp() AND (v.identifier=$1 OR u.id IS NOT NULL)`,
    [linkIdentifier('complete-sign-up',token),linkIdentifier('verify-email',token)]);
  const enrollment=result.rows[0];
  if(!enrollment)throw invalidLink();
  return enrollment;
}

async function priorityEnrollment({ proof_id,email,user_id }:Awaited<ReturnType<typeof findEnrollment>>) {
  if(user_id)return false;
  const [,,scope,invitationId]=proof_id.split(':');
  if(scope==='setup')return true;
  if(scope!=='invited'||!invitationId)return false;
  const invitation=await query(`SELECT 1 FROM invitations i
    JOIN memberships m ON m.company_id=i.company_id AND m.id=i.invited_by
    WHERE i.id=$1 AND i.email=$2 AND i.expires_at>now()
      AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND m.active AND m.role='admin'`,[invitationId,email]);
  return Boolean(invitation.rowCount);
}
async function profileById(client:PoolClient,id:string):Promise<Profile> {
  const local=(await client.query<{email:string}>('SELECT email FROM auth_user WHERE id=$1',[id])).rows[0];
  const p=local&&await profile(local.email.toLowerCase(),client);
  if(p?.id!==id)throw new HttpError(400,'This account is no longer available.');
  return p;
}
async function lockActiveSession(client:PoolClient,session:NonNullable<Awaited<ReturnType<typeof getSession>>>,wait=true) {
  await lockIdentity(client,session.user.email.toLowerCase(),wait);
  const active=await client.query(`SELECT id FROM auth_session
    WHERE id=$1 AND user_id=$2 AND expires_at>clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM auth_verification WHERE identifier=$3)`,
    [session.session.id,session.user.id,recoveryIdentifier(session.user.id)]);
  if(!active.rowCount)throw new HttpError(401,'Sign in to continue.');
}
export async function requireVerifiedSession(client:PoolClient,session:NonNullable<Awaited<ReturnType<typeof getSession>>>) {
  if(!await reservePasswordMutation(client,session.user.email))throw new HttpError(401,'Sign in to continue.');
  await lockActiveSession(client,session,false);
  if(!session.user.emailVerified)throw new HttpError(403,'Verify your email before accepting this invitation.');
}
export async function authGet(request:Request) {
  const url=new URL(request.url),action=url.pathname.replace('/api/auth/','');
  if(action==='verify-email') {
    const next=redirectPath(url.searchParams.get('callbackURL')??undefined,'/account');
    const location=await transaction(async client=>{
      const token=url.searchParams.get('token')??'';
      if(token.length>512)throw new HttpError(400,'This link is invalid or expired. Request a new email.');
      if(!token.includes('.')) {
        const identifier=linkIdentifier('verify-email',token);
        const id=await readLink(client,identifier);
        const p=await profileById(client,id);
        await requireCurrentLink(client,identifier,p.id);
        return p.email_verified ? appOrigin()+next : enrollmentTarget(token,next).href;
      }
      // Honor unexpired mailbox links issued before the identity cutover.
      const secret=process.env.BETTER_AUTH_SECRET;
      const legacy=secret&&secret.length>=32 ? await verifyJWT(token,secret) : null;
      if(!legacy||typeof legacy.email!=='string'||typeof legacy.exp!=='number'||legacy.updateTo)throw invalidLink();
      const p=await profile(legacy.email.toLowerCase(),client);
      if(!p||legacy.userId!==p.id)throw invalidLink();
      if(p.email_verified)return appOrigin()+next;
      await lockIdentity(client,p.email);
      const version=await client.query("SELECT 1 FROM auth_verification WHERE identifier='password-version:'||$1",[p.id]);
      if(version.rowCount)throw invalidLink();
      return (await enrollmentLink(client,p.email.toLowerCase(),next,{expiresBy:legacy.exp*1000})).target.href;
    });
    return new Response(null,{status:302,headers:{Location:location,'Referrer-Policy':'no-referrer'}});
  }
  const session=await getSession(request);
  if(action==='get-session')return Response.json(session?{user:session.user,session:session.session}:null);
  if(action!=='list-sessions')throw new HttpError(404,'Unknown account action.');
  if(!session)throw new HttpError(401,'Sign in to see your sessions.');
  const rows=(await query('SELECT id,user_agent,created_at,expires_at FROM auth_session WHERE user_id=$1 AND expires_at>now() AND length(token)=43 ORDER BY created_at',[session.user.id])).rows;
  return Response.json(rows.map(r=>({id:r.id,token:r.id,userAgent:r.user_agent,createdAt:r.created_at,expiresAt:r.expires_at})));
}

const authPostLimits = {
  'sign-in/email': 5,
  'sign-up/email': 5,
  'complete-sign-up': 40,
  'request-password-reset': 3,
  'reset-password': 40,
  'send-verification-email': 40,
  'sign-out': 40,
  'revoke-session': 40,
  'change-password': 40,
};
type AuthPostAction = keyof typeof authPostLimits;

export function resolveAuthPostAction(action: string) {
  if (Object.prototype.hasOwnProperty.call(authPostLimits, action)) return action as AuthPostAction;
}

export async function authPost(request:Request,action:AuthPostAction,body:Record<string,unknown>) {
  const max=publicLimits.get(action);
  const requester=max===undefined ? undefined : edgeRequester(request);
  if(max!==undefined&&action!=='sign-up/email') {
    if(requester)await limit(`auth:requester:${action}:${requester}`,max);
    await limit(`auth:/api/auth/${action}`,400);
  }
  if(action==='sign-up/email') {
    const email=validEmail(body.email);
    const next=redirectPath(body.callbackURL,'/account');
    const invitationId=await activeEnrollmentInvitation(email,next);
    const companySetup = next === '/setup' && await isSignupPublisher(email);
    const lane=invitationId
      ? {name:':invited',limit:40,pending:4,prefix:'enrollment-invite:'}
      : companySetup
      ? {name:':setup',limit:12,pending:4,prefix:'enrollment-setup:'}
      : {name:'',limit:400,pending:16,prefix:'enrollment:'};
    const signupBudget='auth:/api/auth/sign-up/email'+lane.name;
    if(requester)await limit(`auth:requester:sign-up/email${lane.name}:${requester}`,authPostLimits['sign-up/email']);
    await limit(signupBudget,lane.limit);
    await limit(`${signupBudget}:${email}`,5);
    const emailQueued=await transaction(async client=>{
      if(!await reservePasswordMutation(client,email))return false;
      await lockIdentity(client,email,false);
      if((await profile(email,client))?.email_verified)throw new HttpError(409,'This email already has an account. Sign in or reset your password.');
      const enrollmentPrefix=lane.prefix;
      const recent=await client.query<{payload:string}>(`
        SELECT j.payload FROM auth_verification v JOIN delivery_jobs j
          ON j.event_key=$2||v.identifier OR ($2='enrollment-invite:' AND j.event_key LIKE $2||v.identifier||':%')
        WHERE v.value=$1 AND v.expires_at>now() AND ${enrollmentVersionMatches}
          AND j.created_at>now()-interval '1 minute'
          AND j.status NOT IN ('failed','cancelled','rejected','expired')
        ORDER BY j.created_at DESC LIMIT 5`,[email,enrollmentPrefix]);
      if(invitationId ? recent.rows.some(row=>enrollmentInvitation(row.payload)===invitationId) : recent.rowCount){
        return true;
      }
      const {rows:[admission]}=await client.query<{locked:boolean}>(
        "SELECT pg_try_advisory_xact_lock(hashtext('claim-enrollment-mail'),hashtext($1)) AS locked",[enrollmentPrefix],
      );
      if(!admission.locked)return false;
      const {rows:pending}=await client.query<{payload:string;email:string}>(`
        SELECT j.payload,v.value AS email
        FROM auth_verification v JOIN delivery_jobs j
          ON j.event_key=$1||v.identifier OR ($1='enrollment-invite:' AND j.event_key LIKE $1||v.identifier||':%')
        WHERE v.expires_at>now() AND ${enrollmentVersionMatches} AND (
          (j.status IN ('pending','retry','not_configured','disabled') AND j.attempts<5)
          OR j.status='processing'
          OR (j.status IN ('queued','uncertain') AND j.managed_phase IN ('unknown','receipted'))
        ) LIMIT $2`,[enrollmentPrefix,invitationId?null:lane.pending]);
      if(invitationId) {
        const ids=pending.map(row=>enrollmentInvitation(row.payload));
        const {rows:active}=await client.query<{id:string;email:string}>(`
          SELECT i.id,i.email FROM invitations i
          JOIN memberships m ON m.company_id=i.company_id AND m.id=i.invited_by
          WHERE i.id=ANY($1::uuid[]) AND i.expires_at>now() AND i.accepted_at IS NULL
            AND i.revoked_at IS NULL AND m.active AND m.role='admin'`,[[invitationId,...ids.filter(id=>id!==undefined)]]);
        const invited=new Map(active.map(row=>[row.id,row.email]));
        if(invited.get(invitationId)!==email)return false;
        const activePending=pending.filter((row,index)=>{const id=ids[index];return id!==undefined&&invited.get(id)===row.email;});
        if(activePending.length>=lane.pending)return false;
      } else if(pending.length>=lane.pending)return false;
      const priority=invitationId ? ':invited:'+invitationId : companySetup ? ':setup' : '';
      const {target,identifier,expiresAt}=await enrollmentLink(client,email,next,{priority});
      const eventKey=enrollmentPrefix+identifier+(invitationId ? ':'+invitationId : '');
      const queued=await queueEmail({enrollmentIdentifier:identifier,enrollmentInvitationId:invitationId,expiresAt,verification:true,to:email,subject:'Verify your email · Claim',text:`Verify your email and choose your password for Claim: ${target.href}`},eventKey,client);
      if(!queued)await client.query('DELETE FROM auth_verification WHERE identifier=$1',[identifier]);
      return queued;
    });
    if(!emailQueued)throw new HttpError(503,'Claim could not queue your signup email. Try again.');
    return Response.json({success:true});
  }
  if(action==='complete-sign-up') {
    const password=validPassword(body.password);
    const name=typeof body.name==='string'?body.name.trim().slice(0,120):'';
    if(!name)throw new HttpError(400,'Enter your name.');
    const enrollment=await findEnrollment(body.token);
    const {email,identifier,user_id}=enrollment;
    await limit(`auth:/api/auth/${action}:${email}`,40);
    if(validEmail(body.email)!==email)throw new HttpError(400,'This link does not match the email address you entered.');
    const signupKey=process.env.BETTER_AUTH_SECRET;
    if(!signupKey||signupKey.length<32)throw new HttpError(503,'Claim account services are not configured yet.');
    const existingProfile=async (client?:PoolClient)=>{
      const p=await profile(email,client);
      if(user_id&&p?.id!==user_id)throw invalidLink();
      if(p?.email_verified)throw new HttpError(409,'This email already has an account. Sign in or reset your password.');
      return p;
    };
    const priority=await priorityEnrollment(enrollment);
    return withPublicIdentity(priority?'priorityEnrollment':'enrollment',()=>withPasswordMutation(email,async()=>{
      const initial=await existingProfile();
      const uid=initial?.uid??initial?.id??'claim-'+createHmac('sha256',signupKey).update(email).digest('hex');
      const remote=await nativeUser(email);
      if(remote&&remote.uid!==uid)throw new HttpError(409,'Contact your administrator to recover this identity safely.');
      const epoch=await transaction(async client=>{
        await lockIdentity(client,email);
        const p=await existingProfile(client);
        if(p?.id!==initial?.id||p?.uid!==initial?.uid)throw invalidLink();
        await requireCurrentLink(client,identifier,p?.id);
        if(!p)return;
        await prepareRecovery(client,p.id,identifier);
        return advancePasswordVersion(client,p.id);
      });
      let writeStarted=false;
      return transaction(async client=>{
        await lockIdentity(client,email);
        await consumeLink(client,identifier);
        const p=await existingProfile(client);
        if(p?.id!==initial?.id||p?.uid!==initial?.uid)throw invalidLink();
        if(p)await requirePreparedRecovery(client,p.id,identifier);
        writeStarted=true;
        if(remote) {
          await tenantAuth().updateUser(uid,{password,displayName:name});
          await tenantAuth().revokeRefreshTokens(uid);
        } else {
          const claims=await enrollPassword({uid,email,password,displayName:name,emailVerified:true},priority);
          if(claims.uid!==uid)throw failedCredentials();
        }
        const id=p?.id??randomUUID();
        if(p) {
          await client.query('UPDATE auth_user SET name=$2,email_verified=true,updated_at=now() WHERE id=$1',[id,name]);
          await finishRecovery(client,id);
        } else await client.query('INSERT INTO auth_user (id,name,email,email_verified) VALUES ($1,$2,$3,true)',[id,name,email]);
        await linkProfile(client,id,uid);
        return openSession(client,{id,name,email,email_verified:true},request);
      }).catch(async (error:unknown)=>{
        if(epoch&&(!writeStarted||error instanceof TenantPasswordEnrollmentNotStarted)) {
          await transaction(client=>restorePasswordVersion(client,epoch));
        }
        throw error;
      });
    },getPasswordEnrollmentPool()));
  }
  if(action==='sign-in/email') {
    const email=validEmail(body.email);
    const password=typeof body.password==='string'?body.password:'';
    if(!password||password.length>128)throw failedCredentials();
    return withPublicIdentity('signIn',async()=>{
      const existing=await profile(email);
      if(!existing)throw failedCredentials();
      if(!existing.uid) {
        if(!existing.legacy_password)throw failedCredentials();
        await limit(`auth:legacy-password:${existing.id}`,5);
        if(!await verifyPassword({hash:existing.legacy_password,password}))throw failedCredentials();
      }
      const recovery=recoveryIdentifier(existing.id);
      if(existing.uid&&(await query('SELECT id FROM auth_verification WHERE identifier=$1',[recovery])).rowCount)
        throw failedCredentials();
      const nativeClaims=existing.uid ? await passwordSignIn(email,password) : undefined;
      const signIn=async (client:PoolClient)=>{
        await lockIdentity(client,email,!existing.uid);
        let p=await profile(email,client);
        if(p?.id!==existing.id||p.uid!==existing.uid||p.password_version!==existing.password_version)
          throw failedCredentials();
        if((await client.query('SELECT id FROM auth_verification WHERE identifier=$1',[recovery])).rowCount)throw failedCredentials();
        if(!p.uid) {
          if(existing.uid||p.id!==existing.id||p.legacy_password!==existing.legacy_password)throw failedCredentials();
          const remote=await nativeUser(email);
          if(remote&&remote.uid!==p.id)throw new HttpError(409,'Contact your administrator to recover this identity safely.');
          const claims=remote?await passwordSignIn(email,password):
            await enrollPassword({uid:p.id,email,password,displayName:p.name,emailVerified:p.email_verified});
          if(claims.uid!==p.id)throw failedCredentials();
          await linkProfile(client,p.id,claims.uid);
          p={...p,uid:claims.uid,legacy_password:null};
        } else {
          if(nativeClaims?.uid!==p.uid)throw failedCredentials();
          if(nativeClaims.email_verified&&!p.email_verified) {
            await client.query('UPDATE auth_user SET email_verified=true,updated_at=now() WHERE id=$1',[p.id]);
            p.email_verified=true;
          }
        }
        return openSession(client,p,request,nativeClaims&&new Date(nativeClaims.auth_time*1000));
      };
      return existing.uid
        ? retryIdentityLock(()=>transaction(signIn,undefined,getPasswordSignInPool()))
        : withPasswordMutation(email,signIn);
    },email);
  }
  if(action==='request-password-reset') {
    redirectPath(body.redirectTo,'/reset-password');
    const email=validEmail(body.email);
    await queuePasswordReset(email);
    return Response.json({success:true});
  }
  if(action==='reset-password') {
    const password=validPassword(body.newPassword);
    const identifier=linkIdentifier(action,body.token);
    const {rows:[owner]}=await query<{id:string;email:string}>(`SELECT u.id,lower(u.email) AS email
      FROM auth_verification v JOIN auth_user u ON u.id=v.value
      WHERE v.identifier=$1 AND v.expires_at>clock_timestamp() AND ${resetVersionMatches}`,[identifier]);
    if(!owner)throw invalidLink();
    await withPasswordMutation(owner.email,async()=>{
      const remote=await nativeUser(owner.email);
      const recovery=await transaction(async client=>{
        // Never leave either a recovery or shared connection waiting for a login.
        await lockIdentity(client,owner.email,false);
        const p=await profile(owner.email,client);
        if(p?.id!==owner.id||!await eligibleVersionedAccountLink(client,identifier,p.id))throw invalidLink();
        if(remote&&remote.uid!==(p.uid??p.id))throw new HttpError(409,'Contact your administrator to recover this identity safely.');
        const guard=recoveryIdentifier(p.id);
        const {rows:[previousRecovery]}=await client.query<{value:string}>('SELECT value FROM auth_verification WHERE identifier=$1',[guard]);
        await markRecovery(client,p.id,identifier);
        return {p,epoch:await advancePasswordVersion(client,p.id),guard,previousRecovery};
      });
      const {p}=recovery;
      const uid=remote?.uid??p.id;
      await finishPasswordUpdate(recovery.epoch,async()=>{
        if(remote) {
          await tenantAuth().updateUser(uid,{password,emailVerified:true});
          return;
        }
        const claims=await enrollPassword({uid,email:p.email,password,displayName:p.name,emailVerified:true},true);
        if(claims.uid!==uid)throw failedCredentials();
      },async client=>{
        await lockIdentity(client,owner.email);
        await linkProfile(client,p.id,uid);
        await client.query('UPDATE auth_user SET email_verified=true,updated_at=now() WHERE id=$1',[p.id]);
        await finishRecovery(client,p.id);
        await client.query('DELETE FROM auth_session WHERE user_id=$1',[p.id]);
        await client.query('DELETE FROM auth_verification WHERE identifier=$1 AND value=$2',[identifier,p.id]);
      },remote?.uid,async client=>{
        if(recovery.previousRecovery) {
          await client.query('UPDATE auth_verification SET value=$3 WHERE identifier=$1 AND value=$2',
            [recovery.guard,identifier,recovery.previousRecovery.value]);
        } else {
          await client.query('DELETE FROM auth_verification WHERE identifier=$1 AND value=$2',[recovery.guard,identifier]);
        }
      });
    },getPasswordResetPool(),true);
    return Response.json({success:true});
  }
  const session=await getSession(request);
  if(!session)throw new HttpError(401,'Sign in to continue.');
  if(sessionActions.has(action))await limit(`auth:session:${action}:${session.user.id}`,40);
  if(action==='send-verification-email') {
    const next=redirectPath(body.callbackURL,'/account');
    if(validEmail(body.email)!==session.user.email.toLowerCase())throw new HttpError(403,'Request verification for your own email address.');
    if(session.user.emailVerified)return Response.json({success:true});
    await retryIdentityLock(()=>transaction(async client=>{
      await lockActiveSession(client,session,false);
      const p=await profile(session.user.email.toLowerCase(),client);
      if(p&&!p.email_verified)await issueLink(client,p,'verify-email',next);
    }));
    return Response.json({success:true});
  }
  if(action==='sign-out'||action==='revoke-session') {
    const id=action==='sign-out'?session.session.id:body.token;
    if(typeof id==='string')await query('DELETE FROM auth_session WHERE id=$1 AND user_id=$2',[id,session.user.id]);
    return Response.json({success:true},{headers:id===session.session.id?{'Set-Cookie':cookie('',0)}:{}});
  }
  if(action==='change-password') {
    const password=validPassword(body.newPassword),old=body.currentPassword;
    if(password===old)throw new HttpError(400,'Choose a new password that differs from your current password.');
    if(typeof old!=='string'||old.length>128)throw failedCredentials();
    const email=session.user.email.toLowerCase();
    const claims=await passwordSignIn(email,old);
    if(claims.uid!==session.uid)throw failedCredentials();
    await withPasswordMutation(email,async()=>{
      const epoch=await transaction(async client=>{
        await lockIdentity(client,email);
        const p=await profile(email,client);
        const active=await client.query(`SELECT 1 FROM auth_session WHERE id=$1 AND user_id=$2
          AND created_at=$3::timestamptz AND expires_at>clock_timestamp()
          AND NOT EXISTS (SELECT 1 FROM auth_verification WHERE identifier=$4)`,
          [session.session.id,session.user.id,session.startedExact,recoveryIdentifier(session.user.id)]);
        if(p?.id!==session.user.id||p.uid!==session.uid||!active.rowCount)throw failedCredentials();
        const version=await advancePasswordVersion(client,p.id);
        await markRecovery(client,p.id,version.version);
        await client.query('DELETE FROM auth_session WHERE user_id=$1 AND id<>$2',[p.id,session.session.id]);
        return version;
      });
      await finishPasswordUpdate(epoch,()=>tenantAuth().updateUser(session.uid,{password}),async client=>{
        await lockIdentity(client,email);
        await finishRecovery(client,session.user.id);
        await client.query('DELETE FROM auth_session WHERE user_id=$1 AND id<>$2',[session.user.id,session.session.id]);
        await client.query('UPDATE auth_session SET created_at=clock_timestamp() WHERE id=$1',[session.session.id]);
      },session.uid);
    });
    return Response.json({success:true});
  }
  // Every registered POST action must return through a handler above.
  void (action satisfies never);
  throw new HttpError(404,'Unknown account action.');
}
