import { listClaims } from '../db/repository';
import { Dashboard } from './dashboard';
export default async function Home() {
  let claims = [] as Array<{ id: string; employee: string; merchant: string; amount: string; status: string; exception?: string; age: string }>;
  let databaseError = '';
  try { claims = await listClaims() as typeof claims; } catch (error) { databaseError = error instanceof Error ? error.message : 'Database unavailable'; }
  return <Dashboard claims={claims} databaseError={databaseError} />;
}
