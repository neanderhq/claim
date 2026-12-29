import { Suspense } from 'react';
import { Home } from '../home';
import { PageFallback } from '../page-fallback';
// The root layout's template only applies to child route segments.
export const metadata = { title:{ absolute:'Workspace · Neander Expense Management' } };
export default function Page() { return <Suspense fallback={<PageFallback path="/"/>}><Home/></Suspense>; }
