import "./globals.css";
import "./style.css";
import type { ReactNode } from "react";
export const metadata = { title: { default: 'Workspace · Neander Expenses', template: '%s · Neander Expenses' } };
export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
