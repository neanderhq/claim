import { canRetryDelivery, emailConfigured, retryDelivery } from './automation';
import { requireVerifiedSession } from './auth';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { query } from '../db/client';
import { appOrigin } from './config';
import { settleReasonRequests } from './claims';
import { queueEmail } from './email';
import { assertWritable } from './company-writable';
import { publisherEmail } from './publisher';
import { assertInvitationCapacity } from './invitation-budget';
import { transaction } from './transaction';
import { actor, identity, HttpError, jsonBody, limit, sameOrigin, text, uuid, type Actor } from './http';
const roles = ['admin','finance','manager','employee'];
function role(value: unknown) { if (typeof value !== 'string' || !roles.includes(value)) throw new HttpError(400,'Choose a valid role.'); return value; }
function currency(value: unknown) { const code = text(value,'Currency'); if (!Intl.supportedValuesOf('currency').includes(code)) throw new HttpError(400,'Choose an ISO currency.'); return code; }
function threshold(value: unknown) { if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) throw new HttpError(400,'Receipt threshold must be a nonnegative integer in minor units.'); return value; }
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
async function audit(client: PoolClient, member: Actor, action: string, target: string) { await client.query('INSERT INTO foundation_audit (id,company_id,actor_id,action,target) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), member.company_id, member.user_id, action, target]); }

const unusedReceipt = `NOT EXISTS (
  SELECT 1 FROM report_revisions frozen
  WHERE frozen.company_id=r.company_id AND frozen.report_id=report.id
    AND frozen.snapshot @> jsonb_build_object('receipts',jsonb_build_array(jsonb_build_object('id',r.id::text)))
) AND NOT EXISTS (
  SELECT 1 FROM expense_line_edits edit
  WHERE edit.company_id=r.company_id AND edit.line_id=r.line_id AND edit.receipt_id=r.id
) AND (l.removed_at IS NOT NULL OR NOT EXISTS (
  SELECT 1 FROM receipts matching
  JOIN expense_lines other ON other.company_id=matching.company_id AND other.id=matching.line_id
  WHERE matching.company_id=r.company_id AND matching.id<>r.id AND matching.sha256=r.sha256
    AND other.removed_at IS NULL
))`;

async function reclaimDraftReceipts(client: PoolClient, member: Actor, reportId: string | null) {
  if(reportId) {
    const draft=await client.query(`
      SELECT report.id FROM expense_reports report
      JOIN memberships owner ON owner.company_id=report.company_id AND owner.id=report.owner_id
      WHERE report.company_id=$1 AND report.id=$2 AND report.state='draft' AND NOT owner.active
      FOR UPDATE OF report`,[member.company_id,reportId]);
    if(!draft.rowCount)throw new HttpError(404,'Inactive member draft not found.');
  }
  const {rows}=await client.query<{id:string;size:number}>(`
    SELECT r.id,r.size FROM receipts r
    JOIN expense_lines l ON l.company_id=r.company_id AND l.id=r.line_id
    JOIN expense_reports report ON report.company_id=l.company_id AND report.id=l.report_id
    WHERE r.company_id=$1
      AND (($2::uuid IS NULL AND l.removed_at IS NOT NULL) OR (report.id=$2 AND report.state='draft'))
      AND ${unusedReceipt}
    FOR UPDATE OF r
  `,[member.company_id,reportId]);
  if(rows.length===0)return { receipts:0, bytes:0 };
  const ids=rows.map(receipt=>receipt.id);
  await client.query('DELETE FROM receipt_jobs WHERE company_id=$1 AND receipt_id=ANY($2::uuid[])',[member.company_id,ids]);
  await client.query('DELETE FROM receipts WHERE company_id=$1 AND id=ANY($2::uuid[])',[member.company_id,ids]);
  await client.query(`
    INSERT INTO foundation_audit(id,company_id,actor_id,action,target)
    SELECT gen_random_uuid(),$1,$2,'receipt.reclaimed',id::text FROM unnest($3::uuid[]) AS removed(id)
  `,[member.company_id,member.user_id,ids]);
  if(reportId)await client.query('UPDATE expense_reports SET version=version+1,updated_at=now() WHERE company_id=$1 AND id=$2',[member.company_id,reportId]);
  return { receipts:rows.length, bytes:rows.reduce((total,receipt)=>total+receipt.size,0) };
}

// Enough to add a first expense. The administrator can rename or remove them.
const startingCategories = ['Travel','Accommodation','Meals','Office supplies','Software','Other'];
export async function bootstrap(request: Request) {
  sameOrigin(request);
  // Global durable limit does not trust spoofable proxy/IP headers.
  await limit('company-bootstrap', 5);
  const session = await identity(request), body = await jsonBody(request);
  if (!session.user.emailVerified || !session.tenantEmailVerified) throw new HttpError(403,'Verify your email before setting up your company.');
  if (session.user.email.toLowerCase() !== await publisherEmail()) throw new HttpError(403,'Sign in with the email address you published with in Neander.');
  const name = text(body.name,'Company name'), code = currency(body.currency), receipt = threshold(body.receiptThresholdMinor ?? '0');
  const companyId = randomUUID();
  await transaction(async client => {
    await client.query('LOCK TABLE companies IN SHARE ROW EXCLUSIVE MODE');
    const existing = await client.query(`SELECT 1 FROM companies c WHERE NOT EXISTS (
      SELECT 1 FROM foundation_audit a WHERE a.company_id=c.id AND a.action='template.initialized' AND a.target='claim-template-v1'
    ) LIMIT 1`);
    if (existing.rowCount) throw new HttpError(409,'A company has already been set up. Ask an administrator for an invitation.');
    await requireVerifiedSession(client,session);
    await client.query('INSERT INTO companies (id,name,currency) VALUES ($1,$2,$3)',[companyId,name,code]);
    await client.query('INSERT INTO company_policy (company_id,receipt_threshold_minor) VALUES ($1,$2)',[companyId,receipt]);
    for (const category of startingCategories) await client.query('INSERT INTO categories (id,company_id,name) VALUES ($1,$2,$3)',[randomUUID(),companyId,category]);
    await client.query("INSERT INTO memberships (id,company_id,user_id,role) VALUES ($1,$2,$3,'admin')",[randomUUID(),companyId,session.user.id]);
    await client.query('INSERT INTO foundation_audit (id,company_id,actor_id,action,target) VALUES ($1,$2,$3,$4,$5)',[randomUUID(),companyId,session.user.id,'company.created',companyId]);
  });
  return Response.json({ companyId }, { status:201 });
}
export async function memberships(request: Request) {
  const session = await identity(request);
  const result = await query('SELECT m.id,m.company_id,m.role,c.name,c.currency FROM memberships m JOIN companies c ON c.id=m.company_id WHERE m.user_id=$1 AND m.active=true ORDER BY c.name',[session.user.id]);
  return Response.json({ user: { name:session.user.name,email:session.user.email,emailVerified:session.user.emailVerified }, companies:result.rows });
}
export async function settings(request: Request) {
  const member = await actor(request);
  const company = await query('SELECT c.id,c.name,c.currency,p.version,p.receipt_threshold_minor FROM companies c JOIN company_policy p ON p.company_id=c.id WHERE c.id=$1',[member.company_id]);
  if (member.role !== 'admin') return Response.json({ company:company.rows[0], role:member.role });
  const [people, teams, assignments, categories, centers, invitations, mail, deliveries, inactiveDrafts] = await Promise.all([
    query('SELECT m.id,m.role,m.active,m.version,u.name,u.email FROM memberships m JOIN auth_user u ON u.id=m.user_id WHERE company_id=$1 ORDER BY u.name',[member.company_id]),
    query('SELECT id,name,active FROM teams WHERE company_id=$1 ORDER BY name',[member.company_id]),
    query('SELECT team_id,member_id,manager FROM team_members WHERE company_id=$1',[member.company_id]),
    query('SELECT id,name,active,threshold_minor FROM categories WHERE company_id=$1 ORDER BY name',[member.company_id]),
    query('SELECT id,name,active FROM cost_centers WHERE company_id=$1 ORDER BY name',[member.company_id]),
    query('SELECT id,email,role,team_id,expires_at,accepted_at,revoked_at FROM invitations WHERE company_id=$1 ORDER BY expires_at DESC LIMIT 100',[member.company_id]),
    query(`SELECT count(*) FILTER (WHERE status IN ('pending','processing','queued','retry','not_configured','disabled')) AS pending,count(*) FILTER (WHERE status='retry') AS retrying FROM delivery_jobs WHERE company_id=$1`,[member.company_id]),
    query<{id:string;status:string;attempts:number;last_error:string|null;provider_id:string|null;created_at:Date;managed_phase:'prepared'|'unknown'|'receipted'|null;has_payload:boolean}>("SELECT id,status,attempts,last_error,provider_id,created_at,managed_phase,payload<>'' AS has_payload FROM delivery_jobs WHERE company_id=$1 ORDER BY created_at DESC LIMIT 100",[member.company_id]),
    query<{id:string;title:string;owner:string;receipts:number}>(`
      SELECT report.id,report.title,u.name AS owner,count(*)::int AS receipts
      FROM expense_reports report
      JOIN memberships m ON m.company_id=report.company_id AND m.id=report.owner_id AND NOT m.active
      JOIN auth_user u ON u.id=m.user_id
      JOIN expense_lines l ON l.company_id=report.company_id AND l.report_id=report.id
      JOIN receipts r ON r.company_id=l.company_id AND r.line_id=l.id
      WHERE report.company_id=$1 AND report.state='draft' AND ${unusedReceipt}
      GROUP BY report.id,u.name ORDER BY report.updated_at DESC,report.id LIMIT 100`,[member.company_id])
  ]);
  return Response.json({ company:company.rows[0], role:member.role, people:people.rows, teams:teams.rows, assignments:assignments.rows, categories:categories.rows, costCenters:centers.rows, invitations:invitations.rows, inactiveDrafts:inactiveDrafts.rows, deliveries:deliveries.rows.map(({managed_phase,has_payload,...row})=>({...row,retryable:canRetryDelivery(row.status,row.attempts,managed_phase,has_payload)})), emailDelivery: { configured:emailConfigured(), ...mail.rows[0] } });
}
export async function updateSettings(request: Request) {
  const member = await actor(request,['admin']), body = await jsonBody(request);
  return transaction(async client => {
    // Every administrative mutation locks the company and rechecks authority inside the transaction.
    await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[member.company_id]);
    await assertWritable(client,member.company_id);
    const current = await client.query("SELECT id FROM memberships WHERE id=$1 AND active AND role='admin'",[member.id]);
    if (!current.rowCount) throw new HttpError(403,'Administrator access required.');
    const action = text(body.action,'Action');
    let target = member.company_id;
    if (action === 'policy') {
      const version = Number(body.version);
      if (!Number.isSafeInteger(version)) throw new HttpError(400,'Reload settings before saving.');
      const result = await client.query('UPDATE company_policy SET receipt_threshold_minor=$1,version=version+1 WHERE company_id=$2 AND version=$3 RETURNING company_id',[threshold(body.receiptThresholdMinor),member.company_id,version]);
      if (!result.rowCount) throw new HttpError(409,'Settings changed. Reload and try again.');
      await client.query('UPDATE companies SET name=$1,currency=$2 WHERE id=$3',[text(body.name,'Company name'),currency(body.currency),member.company_id]);
      await settleReasonRequests(client,member);
    } else if (action === 'member') {
      target = uuid(body.id);
      const nextRole = role(body.role);
      if (typeof body.active !== 'boolean' || !Number.isInteger(body.version)) throw new HttpError(400,'Reload members before saving.');
      const result = await client.query('SELECT * FROM memberships WHERE company_id=$1 AND id=$2 FOR UPDATE',[member.company_id,target]);
      const previous = result.rows[0];
      if (!previous) throw new HttpError(404,'Member not found.');
      if (previous.version !== body.version) throw new HttpError(409,'Member changed. Reload and try again.');
      if (previous.active && previous.role === 'admin' && (!body.active || nextRole !== 'admin')) {
        const admins = await client.query("SELECT id FROM memberships WHERE company_id=$1 AND active AND role='admin'",[member.company_id]);
        if (admins.rowCount === 1) throw new HttpError(409,'The company must keep at least one active administrator.');
      }
      await client.query('UPDATE memberships SET role=$1,active=$2,version=version+1 WHERE id=$3',[nextRole,body.active,target]);
      // A person who comes back leads the same teams. Only another role ends that.
      if (!['admin','manager'].includes(nextRole)) await client.query('UPDATE team_members SET manager=false WHERE company_id=$1 AND member_id=$2',[member.company_id,target]);
    } else if (['category','costCenter','team'].includes(action)) {
      const table = { category:'categories', costCenter:'cost_centers', team:'teams' }[action]!;
      if (body.id) {
        target = uuid(body.id);
        if (typeof body.active !== 'boolean') throw new HttpError(400,'Active status is required.');
        const result = await client.query(`UPDATE ${table} SET name=$1,active=$2 WHERE id=$3 AND company_id=$4 RETURNING id`,[text(body.name,'Name'),body.active,target,member.company_id]);
        if (!result.rowCount) throw new HttpError(404,'Record not found.');
      } else { target = randomUUID(); await client.query(`INSERT INTO ${table} (id,company_id,name) VALUES ($1,$2,$3)`,[target,member.company_id,text(body.name,'Name')]); }
    } else if (action === 'categoryThreshold') {
      target=uuid(body.id);
      const value=body.thresholdMinor===''?null:threshold(body.thresholdMinor);
      const result=await client.query('UPDATE categories SET threshold_minor=$1 WHERE company_id=$2 AND id=$3 RETURNING id',[value,member.company_id,target]);
      if(!result.rowCount)throw new HttpError(404,'Category not found.');
      await settleReasonRequests(client,member);
    } else if (action === 'assignment') {
      const teamId = uuid(body.teamId), memberId = uuid(body.memberId);
      target = teamId;
      const team = await client.query('SELECT id FROM teams WHERE company_id=$1 AND id=$2'+(body.remove === true ? '' : ' AND active'),[member.company_id,teamId]);
      const person = await client.query('SELECT role FROM memberships WHERE company_id=$1 AND id=$2'+(body.remove === true ? '' : ' AND active'),[member.company_id,memberId]);
      if (!team.rowCount || !person.rowCount) throw new HttpError(404,'Active team and member are required in this company.');
      if (typeof body.manager !== 'boolean') throw new HttpError(400,'Manager assignment is required.');
      if (body.remove !== true && body.manager && !['admin','manager'].includes(person.rows[0].role)) throw new HttpError(400,'Team managers must have the manager or admin role.');
      if (body.remove === true) await client.query('DELETE FROM team_members WHERE company_id=$1 AND team_id=$2 AND member_id=$3',[member.company_id,teamId,memberId]);
      else await client.query('INSERT INTO team_members (company_id,team_id,member_id,manager) VALUES ($1,$2,$3,$4) ON CONFLICT (team_id,member_id) DO UPDATE SET manager=EXCLUDED.manager',[member.company_id,teamId,memberId,body.manager]);
    } else if (action === 'invite') {
      const email = text(body.email,'Email',254).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400,'Enter a valid email.');
      const nextRole = role(body.role), teamId = body.teamId ? uuid(body.teamId) : null;
      if (teamId && !(await client.query('SELECT id FROM teams WHERE company_id=$1 AND id=$2'+(body.remove === true ? '' : ' AND active'),[member.company_id,teamId])).rowCount) throw new HttpError(404,'Team not found.');
      const existing = await client.query('SELECT m.id FROM memberships m JOIN auth_user u ON u.id=m.user_id WHERE m.company_id=$1 AND lower(u.email)=$2',[member.company_id,email]);
      if (existing.rowCount) throw new HttpError(409,'This person is already a member. Update their membership instead.');
      await assertInvitationCapacity(client,member.company_id,1);
      const token = randomBytes(32).toString('hex'); target = randomUUID();
      await client.query('UPDATE invitations SET revoked_at=now() WHERE company_id=$1 AND email=$2 AND accepted_at IS NULL AND revoked_at IS NULL',[member.company_id,email]);
      await client.query("INSERT INTO invitations (id,company_id,email,role,team_id,token_hash,invited_by,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,now()+interval '7 days')",[target,member.company_id,email,nextRole,teamId,hash(token),member.id]);
      const message = { to:email, subject:'Your invitation · Neander Expense Management', text:`You have been invited to Neander Expense Management. Sign in or create an account with this email, verify it, then accept within 7 days: ${appOrigin()}/invitation?token=${token}` };
      await queueEmail(message, `invitation:${target}`, client, member.company_id);
    } else if (action === 'reclaimDraftReceipts') {
      if (body.confirm !== true) throw new HttpError(400,'Confirm removal of unused draft receipts.');
      const reportId=body.reportId===undefined?null:uuid(body.reportId);
      return Response.json({ saved:true, reclaimed:await reclaimDraftReceipts(client,member,reportId) });
    } else if (action === 'retryDelivery') {
      target = uuid(body.id);
      if (!await retryDelivery(client,target,member.company_id)) throw new HttpError(409,'Only eligible failures with fewer than five submission attempts can retry.');
    } else if (action === 'revokeInvitation') {
      target = uuid(body.id);
      const result = await client.query('UPDATE invitations SET revoked_at=now() WHERE id=$1 AND company_id=$2 AND accepted_at IS NULL RETURNING id',[target,member.company_id]);
      if (!result.rowCount) throw new HttpError(404,'Open invitation not found.');
    } else throw new HttpError(400,'Unknown settings action.');
    await audit(client,member,action,target);
    return Response.json({ saved:true });
  });
}
export async function acceptInvitation(request: Request) {
  sameOrigin(request);
  const session = await identity(request); await limit(`invite:${session.user.id}`,10);
  const body = await jsonBody(request), token = text(body.token,'Invitation token',128);
  const tokenHash=hash(token);
  const email=session.user.email.toLowerCase();
  const pending=await query(`SELECT company_id FROM invitations WHERE token_hash=$1 AND email=$2
    AND expires_at>now() AND accepted_at IS NULL AND revoked_at IS NULL`,[tokenHash,email]);
  const companyId=pending.rows[0]?.company_id;
  if(!companyId)throw new HttpError(400,'Invitation is invalid, expired, or belongs to another email.');
  return transaction(async client => {
    await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE',[companyId]);
    const result = await client.query(
      `SELECT i.* FROM invitations i
       JOIN memberships m ON m.company_id=i.company_id AND m.id=i.invited_by
       WHERE i.token_hash=$1 AND i.company_id=$2 AND i.email=$3 AND i.expires_at>now() AND i.accepted_at IS NULL AND i.revoked_at IS NULL
         AND m.active AND m.role='admin'
       FOR UPDATE OF i`,
      [tokenHash,companyId,email],
    );
    const invite = result.rows[0];
    if (!invite || invite.email !== session.user.email.toLowerCase()) throw new HttpError(400,'Invitation is invalid, expired, or belongs to another email.');
    await requireVerifiedSession(client,session);
    const existing = await client.query('SELECT id FROM memberships WHERE company_id=$1 AND user_id=$2',[companyId,session.user.id]);
    if (existing.rowCount) throw new HttpError(409,'You already belong to this company.');
    const id = randomUUID();
    await client.query('INSERT INTO memberships (id,company_id,user_id,role) VALUES ($1,$2,$3,$4)',[id,companyId,session.user.id,invite.role]);
    if (invite.team_id) {
      const team = await client.query('SELECT id FROM teams WHERE id=$1 AND company_id=$2 AND active',[invite.team_id,companyId]);
      if (!team.rowCount) throw new HttpError(409,'This team is inactive. Ask for a new invitation.');
      await client.query('INSERT INTO team_members (company_id,team_id,member_id) VALUES ($1,$2,$3)',[companyId,invite.team_id,id]);
    }
    await client.query('UPDATE invitations SET accepted_at=now() WHERE id=$1',[invite.id]);
    await client.query('INSERT INTO foundation_audit (id,company_id,actor_id,action,target) VALUES ($1,$2,$3,$4,$5)',[randomUUID(),companyId,session.user.id,'invitation.accepted',invite.id]);
    return Response.json({ companyId });
  });
}
