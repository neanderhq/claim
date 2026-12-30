import { Suspense } from 'react';
import { Home } from '../home';
import { pages, pageTitle } from '../../lib/page-titles';
import { PageFallback } from '../page-fallback';
// The root layout's template only applies to child route segments.
export const metadata = { title:{ absolute:pageTitle(pages['/']) } };
export default function Page() { return <Suspense fallback={<PageFallback path="/"/>}><Home/></Suspense>; }
