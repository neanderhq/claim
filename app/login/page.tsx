import Link from 'next/link';
import { LoginForm } from '../components/LoginForm';
export default function LoginPage(){return <main className="auth-page"><div className="auth-card"><p className="eyebrow">Claim</p><h1>Sign in</h1><p className="muted">Use your company account to continue.</p><LoginForm /><Link href="/forgot-password">Forgot password?</Link></div></main>}
