import { publicCompany } from '../server/logo';
import { AuthScreen, type Mode } from './auth-screen';
import { safeNextPath } from './next-path';

export type AuthPageProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const one = (value: string | string[] | undefined) => typeof value === 'string' ? value : null;
/** A signed-out page with the company it is about: the one that invites, or the only one here. */
export async function AuthPage({ mode, searchParams }: AuthPageProps & { mode: Mode }) {
  const params = await searchParams, next = new URL(safeNextPath(one(params.next)) ?? '/', 'https://claim.invalid');
  const invited = mode === 'invitation' || next.pathname === '/invitation';
  const token = mode === 'invitation' ? one(params.token) : next.searchParams.get('token');
  // Without a readable answer the page works as before.
  const company = invited && !token ? null : await publicCompany(invited ? token : null).catch(() => null);
  return <AuthScreen mode={mode} company={company}/>;
}
