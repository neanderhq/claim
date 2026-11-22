import Link from 'next/link';
import { AcceptInviteForm } from '../components/LoginForm';
export default function AcceptInvitePage(){return <main className="auth-page"><div className="auth-card"><p className="eyebrow">Claim</p><h1>Accept invitation</h1><p className="muted">Set a password for your company account.</p><AcceptInviteForm/><Link href="/login">Back to sign in</Link></div></main>}
