import { Suspense } from 'react';
import { ClaimsScreen } from '../../claims-ui';
import { PageFallback } from '../../page-fallback';
import { pages } from '../../../lib/page-titles';
export const metadata = { title:pages['/claims'] };
export default function Page() { return <Suspense fallback={<PageFallback path="/claims"/>}><ClaimsScreen/></Suspense>; }
