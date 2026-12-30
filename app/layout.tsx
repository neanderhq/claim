import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "./globals.css";
import "./claim.css";
import "../components/house/motion.css";
import "../components/house/loader.css";
import "../components/house/actions-and-data.css";
import "../components/house/standard.css";
import type { ReactNode } from "react";
import { appName, pages, pageTitle } from "../lib/page-titles";
import { themeScript } from "../components/house/theme";
export const metadata = {
  icons: {
    icon: [
      {url: "/brand.svg", type: "image/svg+xml", sizes: "any"},
      ...[16,32,48].map(size => ({url: `/brand-${size}.png`, type: "image/png", sizes: `${size}x${size}`}))
    ],
    apple: [{url: "/brand-180.png", type: "image/png", sizes: "180x180"}]
  },
 title: { default: pageTitle(pages['/']), template: `%s · ${appName}` } };
export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{__html:themeScript}}/></head><body>{children}</body></html>;
}
