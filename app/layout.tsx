import "./globals.css";
import "./style.css";
import type { ReactNode } from "react";
export const metadata = {
  icons: {
    icon: [
      {url: "/brand.svg", type: "image/svg+xml", sizes: "any"},
      ...[16,32,48].map(size => ({url: `/brand-${size}.png`, type: "image/png", sizes: `${size}x${size}`}))
    ],
    apple: [{url: "/brand-180.png", type: "image/png", sizes: "180x180"}]
  },
 title: { default: 'Workspace · Neander Expense Management', template: '%s · Neander Expense Management' } };
export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
