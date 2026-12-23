import "./globals.css";
import { ConsentPrompt } from "@barrelsgd/ui/components/consent-prompt";
import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";
import { defaultConsentForCountry } from "@barrelsgd/ui/lib/consent";

import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { headers } from "next/headers";
import { RootSkipLink } from "@/components/root-skip-link";
import { env } from "@/env";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  fallback: ["system-ui", "sans-serif"],
  display: "swap",
});

export const metadata: Metadata = {
  // Absolute base for canonical links; unset means relative links only.
  ...(env.NEXT_PUBLIC_SITE_URL
    ? { metadataBase: new URL(env.NEXT_PUBLIC_SITE_URL) }
    : {}),
  title: {
    default: "Barrels Bookings",
    template: "%s | Barrels Bookings",
  },
  description:
    "Online appointment booking for Grenada businesses, by Barrels Grenada.",
  openGraph: {
    siteName: "Barrels Bookings",
    locale: "en_GB",
    type: "website",
  },
  twitter: { card: "summary" },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // The CSP nonce is made per request in src/proxy.ts (#2348, NONCE_APPS).
  // Reading the request headers renders every route per request: a page built
  // at deploy time has no nonce, and its scripts would be blocked under the
  // policy. Next puts the nonce on its own scripts by itself; this read only
  // makes the pages dynamic (the studio's boot script takes the nonce itself).
  const requestHeaders = await headers();
  const regionDefault = defaultConsentForCountry(
    requestHeaders.get("cf-ipcountry")
  );
  // suppressHydrationWarning: the studio's boot script (`@barrelsgd/theme`)
  // sets display attributes on <html> before hydration.
  return (
    <html className={inter.variable} lang="en" suppressHydrationWarning>
      <body className="bg-background text-foreground min-h-dvh font-sans antialiased">
        <PublicEnvScript />
        <RootSkipLink />
        {children}
        {/* Legal pages live on the Barrels site, not on this app. */}
        <ConsentPrompt
          privacyHref="https://barrels.gd/privacy"
          regionDefault={regionDefault}
        />
      </body>
    </html>
  );
}
