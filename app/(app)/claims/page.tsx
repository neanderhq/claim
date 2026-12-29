import { Suspense } from 'react';
import { ClaimsScreen } from '../../claims-ui';
import { PageFallback } from '../../parts';
export const metadata = { title:'Expense reports' };
export default function Page() { return <Suspense fallback={<PageFallback label="Loading expense reports…"/>}><ClaimsScreen/></Suspense>; }
