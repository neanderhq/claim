import { AuthPage, type AuthPageProps } from '../auth-page';
import { authTitles } from '../../lib/page-titles';
export const dynamic = 'force-dynamic';
export const metadata = { title:authTitles['sign-up'] };
export default function Page(props:AuthPageProps) { return <AuthPage mode="sign-up" {...props}/>; }
