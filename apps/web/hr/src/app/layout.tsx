import "./globals.css";
import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";

import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { connection } from "next/server";
import { RootSkipLink } from "@/components/root-skip-link";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  fallback: ["system-ui", "sans-serif"],
  display: "swap",
});

export const metadata: Metadata = {
  title: {
    default: "Barrels HR",
    template: "%s | Barrels HR",
  },
  description: "Barrels HR: staff records and HR work for each organisation.",
  // Staff-only pages: never indexed.
  robots: { index: false, follow: false },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // The CSP nonce is made per request in src/proxy.ts (#2348). A page built at
  // deploy time has no nonce, and its scripts would be blocked, so render
  // every route per request.
  await connection();
  // suppressHydrationWarning on <html>: the boot script (`@barrelsgd/theme`)
  // sets display attributes before hydration.
  return (
    <html className={inter.variable} lang="en" suppressHydrationWarning>
      <body className="bg-background text-foreground min-h-screen font-sans antialiased">
        <PublicEnvScript />
        <RootSkipLink />
        {children}
      </body>
    </html>
  );
}
