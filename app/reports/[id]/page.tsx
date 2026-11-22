import { notFound, redirect } from 'next/navigation';
import { currentUser } from '../../lib/auth';
import { getReport } from '../../lib/domain';
import ReportDetail from '../../components/ReportDetail';
export default async function ReportPage({params}:{params:Promise<{id:string}>}){const user=await currentUser();if(!user)redirect('/login');const report=getReport(user,(await params).id);if(!report)notFound();return <main className="page"><a href="/">← Dashboard</a><h1>Report review</h1><ReportDetail report={report} userRole={user.role}/></main>}
