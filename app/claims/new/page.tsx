import { redirect } from 'next/navigation';
import { currentUser } from '../../lib/auth';
import ClaimForm from '../../components/ClaimForm';
export default async function NewClaimPage(){if(!await currentUser()) redirect('/login');return <main className="page"><a href="/">← Dashboard</a><h1>New claim</h1><p className="muted">Drafts retain their inputs until you resolve exceptions and submit.</p><ClaimForm /></main>}
