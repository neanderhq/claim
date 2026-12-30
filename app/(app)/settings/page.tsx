import { Suspense } from 'react';
import { SettingsScreen } from '../../settings-ui';
import { PageFallback } from '../../page-fallback';
import { pages } from '../../../lib/page-titles';
export const metadata = { title:pages['/settings'] };
export default function Page() { return <Suspense fallback={<PageFallback path="/settings"/>}><SettingsScreen/></Suspense>; }
