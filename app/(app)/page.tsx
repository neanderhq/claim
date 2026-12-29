import { Home } from '../home';
// The root layout's template only applies to child route segments.
export const metadata = { title:{ absolute:'Workspace · Neander Expense Management' } };
export default function Page() { return <Home/>; }
