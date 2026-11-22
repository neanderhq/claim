import type { Metadata } from 'next';
import './style.css';
export const metadata: Metadata = { title: 'Claim', description: 'Expense claims and approvals' };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body>{children}</body></html>; }
