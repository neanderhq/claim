import project from '../project.json';
import { currentUser } from './lib/auth';
import { listClaims, listReports } from './lib/domain';
import { listJobs } from './lib/jobs';
import Dashboard from './components/Dashboard';
export default async function Home() { const user = await currentUser(); if (!user) return <main className="landing"><div className="brand-mark">C</div><p className="eyebrow">{project.name} · private workspace</p><h1>Ready to build.</h1><p className="lede">A durable expense claims and approvals workspace for teams that need every decision and receipt to stay traceable.</p><div className="actions"><a className="button" href="/login">Sign in</a><a className="button secondary" href="/forgot-password">Reset access</a></div><div className="feature-row"><span>Exact totals</span><span>Approval snapshots</span><span>Finance-only exports</span></div></main>; return <Dashboard user={user} claims={listClaims(user)} reports={listReports(user)} jobs={listJobs(user.company_id)} />; }
