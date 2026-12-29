import { Suspense } from 'react';
import { ClaimsScreen } from '../../claims-ui';
export const metadata = { title:'Expense reports' };
export default function Page() { return <Suspense><ClaimsScreen/></Suspense>; }
