import Link from 'next/link';
import { ResetForm } from '../components/LoginForm';
export default function ResetPage(){return <main className="auth-page"><div className="auth-card"><p className="eyebrow">Claim</p><h1>Choose a new password</h1><ResetForm /><Link href="/login">Back to sign in</Link></div></main>}
