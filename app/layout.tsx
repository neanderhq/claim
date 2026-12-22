import "@fontsource/inter/400.css";
import "@fontsource/inter/600.css";
import "./globals.css";
import "./style.css";
import type { ReactNode } from "react";
export const metadata = { title: { default: 'Workspace · Neander Expenses', template: '%s · Neander Expenses' } };
export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
