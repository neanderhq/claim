import { ClaimsScreen } from '../claims-ui';
import { Suspense } from 'react';
export default function Page(){return <Suspense fallback={<p>Loading reports…</p>}><ClaimsScreen/></Suspense>;}
