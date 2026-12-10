import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { verifyJWT, verifyPassword } from 'better-auth/crypto';
import type { PoolClient } from 'pg';
import { getPasswordMutationPool, query } from '../db/client';
import { safeNextPath } from '../app/next-path';
import { appOrigin } from './config';
import { queueEmail } from './email';
import { HttpError } from './http';
import { enrollPassword, nativeUser, passwordSignIn, tenantAuth } from './managed-auth';
import { TenantPasswordEnrollmentNotStarted } from './tenant-password-enrollment';
import { transaction } from './transaction';

const identityProvider='neander-identity';
const sessionCookie='claim-session';
const sessionSeconds=60*60*24*7;
const tokenAge=60*60*1000;
type Profile={id:string;name:string;email:string;email_verified:boolean;uid:string|null;legacy_password:string|null};
const digest=(value:string)=>createHash('sha256').update(value).digest('base64url');
const wireUser=(p:Profile)=>({id:p.id,name:p.name,email:p.email,emailVerified:p.email_verified});
// Existing reset links have no version until the account first changes its password.
const resetVersionMatches=`split_part(v.id, ':', 2)=COALESCE((
  SELECT value FROM auth_verification WHERE identifier='password-version:'||v.value
),'')`;

function lockIdentity(client:PoolClient,email:string) {
  return client.query("SELECT pg_advisory_xact_lock(hashtext('claim-identity'),hashtext($1))",[email.toLowerCase()]);
}

export async function reservePasswordMutation(client:PoolClient,email:string) {
  const {rows:[reservation]}=await client.query<{locked:boolean}>(
    "SELECT pg_try_advisory_xact_lock(hashtext('claim-password-mutation'),hashtext($1)) AS locked",[email.toLowerCase()],
  );
  return reservation.locked;
}

async function withPasswordMutation<T>(email:string,work:()=>Promise<T>,waitForTurn=false) {
  const retry=()=>new HttpError(503,'Claim account services are busy. Try again shortly.');
  const client=await getPasswordMutationPool().connect().catch(()=>{throw retry();});
  try {
    await client.query('BEGIN');
    if(waitForTurn) {
      await client.query("SET LOCAL lock_timeout='8s'");
      try {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('claim-password-mutation'),hashtext($1))",[email]);
      } catch(error) {
        if((error as {code?:string}).code==='55P03')throw retry();
        throw error;
      }
    } else if(!await reservePasswordMutation(client,email)) {
      throw new HttpError(409,'Your account credentials are already being updated. Try again shortly.');
    }
    return await work();
  } finally {
    try {await client.query('ROLLBACK');} finally {client.release();}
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

async function finishPasswordUpdate(
  epoch:Awaited<ReturnType<typeof advancePasswordVersion>>,
  update:()=>Promise<unknown>,finalize:(client:PoolClient)=>Promise<void>,revokeUid?:string,
) {
  try {
    await update();
  } catch(error) {
    // Restore eligibility only when the client confirms it made no provider request.
    if(error instanceof TenantPasswordEnrollmentNotStarted) {
      if(epoch.previous===undefined) {
        await query('DELETE FROM auth_verification WHERE identifier=$1 AND value=$2',[epoch.identifier,epoch.version]);
      } else {
        await query('UPDATE auth_verification SET value=$3 WHERE identifier=$1 AND value=$2',
          [epoch.identifier,epoch.version,epoch.previous]);
      }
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
export async function eligibleResetLink(client:PoolClient,identifier:string,id:string) {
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
  const sql=`SELECT u.id,u.name,u.email,u.email_verified,n.account_id AS uid,l.password AS legacy_password
     FROM auth_user u
     LEFT JOIN auth_account n ON n.user_id=u.id AND n.provider_id=$2
     LEFT JOIN auth_account l ON l.user_id=u.id AND l.provider_id='credential'
     WHERE lower(u.email)=$1 ORDER BY n.id NULLS LAST LIMIT 1`;
  const params=[email,identityProvider];
  return (client?await client.query<Profile>(sql,params):await query<Profile>(sql,params)).rows[0];
}

async function linkProfile(client:PoolClient,id:string,uid:string) {
  const linked=await client.query('SELECT user_id FROM auth_account WHERE provider_id=$1 AND account_id=$2',[identityProvider,uid]);
  if(linked.rowCount&&linked.rows[0].user_id!==id)throw new HttpError(409,'This identity already belongs to another Claim profile.');
  if(!linked.rowCount)await client.query('INSERT INTO auth_account (id,account_id,provider_id,user_id) VALUES ($1,$2,$3,$4)',[randomUUID(),uid,identityProvider,id]);
  await client.query("UPDATE auth_account SET password=NULL,updated_at=now() WHERE user_id=$1 AND provider_id='credential'",[id]);
}
function cookie(value:string,maxAge=sessionSeconds) {
  return `${sessionCookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${appOrigin().startsWith('https:')?'; Secure':''}`;
}
async function openSession(client:PoolClient,p:Profile,request:Request) {
  const raw=randomBytes(32).toString('base64url'),id=randomUUID();
  // now() would use the transaction start, before remote identity enrollment.
  await client.query("INSERT INTO auth_session (id,token,user_id,expires_at,created_at,user_agent) VALUES ($1,$2,$3,clock_timestamp()+interval '7 days',clock_timestamp(),$4)",
    [id,digest(raw),p.id,request.headers.get('user-agent')?.slice(0,500)||null]);
  return Response.json({user:wireUser(p)}, {headers:{'Set-Cookie':cookie(raw)}});
}

export async function getSession(request:Request) {
  const raw=request.headers.get('cookie')?.match(/(?:^|;\s*)claim-session=([\w-]{43})(?:;|$)/)?.[1];
  if(!raw)return null;
  const record=(await query<Profile&{session_id:string;started_at:Date}>(`SELECT u.id,u.name,u.email,u.email_verified,n.account_id AS uid,s.id AS session_id,s.created_at AS started_at
    FROM auth_session s JOIN auth_user u ON u.id=s.user_id JOIN auth_account n ON n.user_id=u.id AND n.provider_id=$2
    WHERE s.token=$1 AND s.expires_at>now()`,[digest(raw),identityProvider])).rows[0];
  if(!record?.uid)return null;
  try {
    const remote=await tenantAuth().getUser(record.uid);
    if(remote.disabled||remote.email?.toLowerCase()!==record.email.toLowerCase()||
      Date.parse(remote.tokensValidAfterTime??'')>record.started_at.getTime())return null;
  } catch(error) {
    if((error as {code?:string}).code==='auth/user-not-found')return null;
    throw error;
  }
  return {user:wireUser(record),session:{id:record.session_id,token:record.session_id},uid:record.uid};
}

async function issueLink(client:PoolClient,p:Profile,kind:'verify-email'|'reset-password',callback:string) {
  const token=randomBytes(32).toString('base64url');
  const identifier=digest(kind+':'+token);
  const expiry=new Date(Date.now()+tokenAge);
  const target=new URL(kind==='verify-email'?'/api/auth/verify-email':'/reset-password',appOrigin());
  target.searchParams.set('token',token);
  if(kind==='verify-email')target.searchParams.set('callbackURL',callback);
  const id=randomUUID();
  if(kind==='reset-password') {
    await client.query(`INSERT INTO auth_verification (id,identifier,value,expires_at)
      VALUES ($1||':'||COALESCE((SELECT value FROM auth_verification WHERE identifier='password-version:'||$3),''),$2,$3,$4)`,[id,identifier,p.id,expiry]);
  } else await client.query('INSERT INTO auth_verification (id,identifier,value,expires_at) VALUES ($1,$2,$3,$4)',[id,identifier,p.id,expiry]);
  if(kind==='verify-email')await queueEmail({accountId:p.id,expiresAt:+expiry,verification:true,to:p.email,subject:'Verify your email · Claim',text:`Verify your email for Claim: ${target.href}`},'verification:'+identifier,client);
  else await queueEmail({accountId:p.id,expiresAt:+expiry,resetIdentifier:identifier,to:p.email,subject:'Reset your password · Claim',text:`Reset your Claim password (expires in one hour): ${target.href}`},'reset:'+identifier,client);
}
function invalidLink() {return new HttpError(400,'This link is invalid or expired. Request a new email.');}

async function consumeVerificationLink(client:PoolClient,token:string):Promise<Profile> {
  const identifier=digest('verify-email:'+token);
  const found=(await client.query<{value:string}>(`DELETE FROM auth_verification v
    WHERE identifier=$1 AND expires_at>now()
    RETURNING value`,[identifier])).rows[0];
  if(!found)throw invalidLink();
  const local=(await client.query<{email:string}>('SELECT email FROM auth_user WHERE id=$1',[found.value])).rows[0];
  const p=local&&await profile(local.email.toLowerCase(),client);
  if(!p)throw new HttpError(400,'This account is no longer available.');
  return p;
}
export async function markMailboxVerified(client:PoolClient,id:string) {
  // Claim records the proof from its own email link or invitation.
  await client.query('UPDATE auth_user SET email_verified=true,updated_at=now() WHERE id=$1',[id]);
}
export async function authGet(request:Request) {
  const url=new URL(request.url),action=url.pathname.replace('/api/auth/','');
  if(action==='verify-email') {
    const next=redirectPath(url.searchParams.get('callbackURL')??undefined,'/account');
    await transaction(async client=>{
      const token=url.searchParams.get('token')??'';
      if(token.length>512)throw new HttpError(400,'This link is invalid or expired. Request a new email.');
      if(!token.includes('.')) {
        const p=await consumeVerificationLink(client,token);
        if(!p.uid)throw new HttpError(409,'Sign in and request a new verification email.');
        await markMailboxVerified(client,p.id);
        return;
      }
      // Honor unexpired mailbox links issued before the identity cutover.
      const secret=process.env.BETTER_AUTH_SECRET;
      const legacy=secret&&secret.length>=32 ? await verifyJWT(token,secret) : null;
      const p=legacy&&typeof legacy.email==='string'&&typeof legacy.exp==='number'&&!legacy.updateTo
        ? await profile(legacy.email.toLowerCase(),client) : undefined;
      if(!p||legacy?.userId!==p.id)throw new HttpError(400,'This link is invalid or expired. Request a new email.');
      await markMailboxVerified(client,p.id);
    });
    return new Response(null,{status:302,headers:{Location:appOrigin()+next}});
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
  'request-password-reset': 3,
  'reset-password': 40,
  'send-verification-email': 40,
  'sign-out': 40,
  'revoke-session': 40,
  'change-password': 40,
};
type AuthPostAction = keyof typeof authPostLimits;

export function resolveAuthPostAction(action: string) {
  if (!Object.prototype.hasOwnProperty.call(authPostLimits, action)) return;
  const id = action as AuthPostAction;
  return { id, limit: authPostLimits[id] };
}

export async function authPost(request:Request,action:AuthPostAction,body:Record<string,unknown>) {
  if(action==='sign-up/email'||action==='sign-in/email') {
    const email=validEmail(body.email);
    const password=action==='sign-up/email'?validPassword(body.password):typeof body.password==='string'?body.password:'';
    if(!password||password.length>128)throw failedCredentials();
    const signInOrCreate=()=>transaction(async client=>{
      await lockIdentity(client,email);
      let p=await profile(email,client);
      if(action==='sign-up/email') {
        const next=redirectPath(body.callbackURL,'/account');
        if(p)throw new HttpError(409,'This email already has an account. Sign in or reset your password.');
        const name=typeof body.name==='string'?body.name.trim().slice(0,120):'';
        if(!name)throw new HttpError(400,'Enter your name.');
        const signupKey=process.env.BETTER_AUTH_SECRET;
        if(!signupKey||signupKey.length<32)throw new HttpError(503,'Claim account services are not configured yet.');
        const uid='claim-'+createHmac('sha256',signupKey).update(email).digest('hex');
        const prior=await nativeUser(email);
        if(prior) {
          if(prior.uid!==uid||(await passwordSignIn(email,password)).uid!==uid)throw failedCredentials();
        } else {
          if((await enrollPassword({uid,email,password,displayName:name})).uid!==uid)throw failedCredentials();
        }
        const id=randomUUID();
        await client.query('INSERT INTO auth_user (id,name,email,email_verified) VALUES ($1,$2,$3,false)',[id,name,email]);
        await linkProfile(client,id,uid);
        p={id,name,email,uid,email_verified:false,legacy_password:null};
        await issueLink(client,p,'verify-email',next);
      } else {
        if(!p)throw failedCredentials();
        if(!p.uid) {
          if(!p.legacy_password||!await verifyPassword({hash:p.legacy_password,password}))throw failedCredentials();
          const remote=await nativeUser(email);
          if(remote&&remote.uid!==p.id)throw new HttpError(409,'Contact your administrator to recover this identity safely.');
          const claims=remote?await passwordSignIn(email,password):
            await enrollPassword({uid:p.id,email,password,displayName:p.name,emailVerified:p.email_verified});
          if(claims.uid!==p.id)throw failedCredentials();
          await linkProfile(client,p.id,claims.uid);
          p={...p,uid:claims.uid,legacy_password:null};
        } else {
          const claims=await passwordSignIn(email,password);
          if(claims.uid!==p.uid)throw failedCredentials();
          if(claims.email_verified&&!p.email_verified) {
            await client.query('UPDATE auth_user SET email_verified=true,updated_at=now() WHERE id=$1',[p.id]);
            p.email_verified=true;
          }
        }
      }
      return openSession(client,p,request);
    });
    // Legacy sign-in enrolls a provider password, so it shares the reset reservation.
    if(action==='sign-in/email') {
      const existing=await profile(email);
      if(!existing)throw failedCredentials();
      if(!existing.uid)return withPasswordMutation(email,signInOrCreate);
    }
    return signInOrCreate();
  }
  if(action==='request-password-reset') {
    redirectPath(body.redirectTo,'/reset-password');
    const email=validEmail(body.email);
    await withPasswordMutation(email,()=>transaction(async client=>{
      await lockIdentity(client,email);
      const p=await profile(email,client);
      if(p)await issueLink(client,p,'reset-password','/reset-password');
    }),true);
    return Response.json({success:true});
  }
  if(action==='reset-password') {
    const password=validPassword(body.newPassword);
    if(typeof body.token!=='string'||body.token.length>512)throw invalidLink();
    const identifier=digest('reset-password:'+body.token);
    const {rows:[owner]}=await query<{id:string;email:string}>(`SELECT u.id,lower(u.email) AS email
      FROM auth_verification v JOIN auth_user u ON u.id=v.value
      WHERE v.identifier=$1 AND v.expires_at>clock_timestamp() AND ${resetVersionMatches}`,[identifier]);
    if(!owner)throw invalidLink();
    await withPasswordMutation(owner.email,async()=>{
      const p=await profile(owner.email);
      if(!p||p.id!==owner.id)throw invalidLink();
      const remote=await nativeUser(p.email);
      if(remote&&remote.uid!==(p.uid??p.id))throw new HttpError(409,'Contact your administrator to recover this identity safely.');
      const uid=remote?.uid??p.id;
      const epoch=await transaction(async client=>{
        await lockIdentity(client,owner.email);
        const current=await profile(owner.email,client);
        if(current?.id!==p.id||current.uid!==p.uid||!await eligibleResetLink(client,identifier,p.id))throw invalidLink();
        return advancePasswordVersion(client,p.id);
      });
      await finishPasswordUpdate(epoch,async()=>{
        if(remote) {
          await tenantAuth().updateUser(uid,{password,emailVerified:true});
          return;
        }
        const claims=await enrollPassword({uid,email:p.email,password,displayName:p.name,emailVerified:true});
        if(claims.uid!==uid)throw failedCredentials();
      },async client=>{
        await lockIdentity(client,owner.email);
        await linkProfile(client,p.id,uid);
        await client.query('UPDATE auth_user SET email_verified=true,updated_at=now() WHERE id=$1',[p.id]);
        await client.query('DELETE FROM auth_session WHERE user_id=$1',[p.id]);
        await client.query('DELETE FROM auth_verification WHERE identifier=$1 AND value=$2',[identifier,p.id]);
      },remote?.uid);
    });
    return Response.json({success:true});
  }
  const session=await getSession(request);
  if(!session)throw new HttpError(401,'Sign in to continue.');
  if(action==='send-verification-email') {
    const next=redirectPath(body.callbackURL,'/account');
    if(validEmail(body.email)!==session.user.email.toLowerCase())throw new HttpError(403,'Request verification for your own email address.');
    await transaction(async client=>{
      const p=await profile(session.user.email.toLowerCase(),client);
      if(p&&!p.email_verified)await issueLink(client,p,'verify-email',next);
    });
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
    await withPasswordMutation(email,async()=>{
      const claims=await passwordSignIn(email,old);
      if(claims.uid!==session.uid)throw failedCredentials();
      const epoch=await transaction(async client=>{
        await lockIdentity(client,email);
        const p=await profile(email,client);
        const active=await client.query('SELECT 1 FROM auth_session WHERE id=$1 AND user_id=$2 AND expires_at>clock_timestamp()',
          [session.session.id,session.user.id]);
        if(p?.id!==session.user.id||p.uid!==session.uid||!active.rowCount)throw failedCredentials();
        return advancePasswordVersion(client,p.id);
      });
      await finishPasswordUpdate(epoch,()=>tenantAuth().updateUser(session.uid,{password}),async client=>{
        await lockIdentity(client,email);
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
