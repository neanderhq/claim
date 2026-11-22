import { notFound, redirect } from 'next/navigation';
import { currentUser } from '../../lib/auth';
import { getClaim } from '../../lib/domain';
import ClaimDetail from '../../components/ClaimDetail';
export default async function ClaimPage({params}:{params:Promise<{id:string}>}){const user=await currentUser();if(!user)redirect('/login');const claim=getClaim(user,(await params).id);if(!claim)notFound();return <main className="page"><a href="/">← Dashboard</a><h1>Claim review</h1><ClaimDetail claim={claim}/></main>}
