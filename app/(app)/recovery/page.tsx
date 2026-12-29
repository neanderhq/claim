import { Suspense } from 'react';
import { PageFallback } from '../../page-fallback';
import { SettingsScreen } from '../../settings-ui';
export const metadata = { title:'Backup and restore' };
export default function RecoveryPage() { return <Suspense fallback={<PageFallback path="/recovery"/>}><SettingsScreen start="recovery"/></Suspense>; }
