import Link from 'next/link';
import { ForgotForm } from '../components/LoginForm';
export default function ForgotPage(){return <main className="auth-page"><div className="auth-card"><p className="eyebrow">Claim</p><h1>Reset access</h1><p className="muted">We will queue a one-use reset message when the account exists.</p><ForgotForm /><Link href="/login">Back to sign in</Link></div></main>}
