import "./globals.css";
import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";

import { SkipLink } from "@barrelsgd/ui/components/ui/skip-link";
import type { Metadata } from "next";
import { Noto_Sans } from "next/font/google";
import { connection } from "next/server";

// The brand font: --brand-font-sans resolves to --font-noto-sans, so without
// this load every device fell back to its own system font.
const notoSans = Noto_Sans({
  display: "swap",
  subsets: ["latin"],
  variable: "--font-noto-sans",
});

export const metadata: Metadata = {
  title: {
    default: "GMS Dashboard",
    template: "%s | GMS Dashboard",
  },
  description:
    "Raw model guidance for Grenada, from the Grenada Meteorological Service.",
  // Customer service behind sign-in: keep the shell out of search engines.
  robots: { index: false, follow: false },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // The CSP nonce is made per request in src/proxy.ts (#2348). A page built at
  // deploy time has no nonce, and its scripts would be blocked, so render
  // every route per request.
  await connection();
  return (
    <html className={notoSans.variable} lang="en">
      <body className="bg-background text-foreground min-h-screen antialiased">
        <PublicEnvScript />
        <SkipLink />
        {children}
      </body>
    </html>
  );
}
