import { Workspace } from './foundation-ui';
// The root layout's template only applies to child route segments.
export const metadata = { title:{ absolute:'Workspace · Expenses' } };
export default function Home() { return <Workspace/>; }
