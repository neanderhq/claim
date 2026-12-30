import { AuthScreen } from '../auth-screen';
import { authTitles } from '../../lib/page-titles';
export const metadata = { title:authTitles['sign-up'] };
export default function Page() { return <AuthScreen mode="sign-up"/>; }
