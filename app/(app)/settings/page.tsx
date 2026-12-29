import { Suspense } from 'react';
import { SettingsScreen } from '../../settings-ui';
import { PageFallback } from '../../parts';
export const metadata = { title:'Company settings' };
export default function Page() { return <Suspense fallback={<PageFallback label="Loading settings…"/>}><SettingsScreen/></Suspense>; }
