import { AuthScreen } from '../auth-screen';
import { authTitles } from '../../lib/page-titles';
export const metadata = { title:authTitles['forgot-password'] };
export default function Page() { return <AuthScreen mode="forgot-password"/>; }
