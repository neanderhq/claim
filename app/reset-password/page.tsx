import { AuthScreen } from '../auth-screen';
import { authTitles } from '../../lib/page-titles';
export const metadata = { title:authTitles['reset-password'] };
export default function Page() { return <AuthScreen mode="reset-password"/>; }
