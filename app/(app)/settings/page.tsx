import { Suspense } from 'react';
import { SettingsScreen } from '../../settings-ui';
import { PageFallback } from '../../page-fallback';
export const metadata = { title:'Company settings' };
export default function Page() { return <Suspense fallback={<PageFallback path="/settings"/>}><SettingsScreen/></Suspense>; }
