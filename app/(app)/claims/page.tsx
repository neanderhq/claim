import { Suspense } from 'react';
import { ClaimsScreen } from '../../claims-ui';
import { PageFallback } from '../../page-fallback';
export const metadata = { title:'Expense reports' };
export default function Page() { return <Suspense fallback={<PageFallback path="/claims"/>}><ClaimsScreen/></Suspense>; }
