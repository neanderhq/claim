import { Suspense } from 'react';
import { SettingsScreen } from '../../settings-ui';
export const metadata = { title:'Company settings' };
export default function Page() { return <Suspense><SettingsScreen/></Suspense>; }
