import { redirect } from 'next/navigation';
// This page is part of the settings now. Old links keep working.
export default function Page() { redirect('/settings?section=storage'); }
