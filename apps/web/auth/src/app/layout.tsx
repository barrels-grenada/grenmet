import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";
import { SkipLink } from "@barrelsgd/ui/components/ui/skip-link";
import { defaultConsentForCountry } from "@barrelsgd/ui/lib/consent";
import { scriptNonceFromHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import type { Metadata } from "next";
import localFont from "next/font/local";
import { headers } from "next/headers";
import { env } from "@/lib/env";
import { Providers } from "./providers";
import "./globals.css";

// Manrope, the Barrels "Plain" brand face, self-hosted as in the account app
// (docs/design/account.md; OFL licence beside the file).
const manrope = localFont({
  src: "../fonts/manrope-latin-wght.woff2",
  display: "swap",
  variable: "--font-manrope",
  fallback: ["system-ui", "sans-serif"],
  weight: "200 800",
});

export const metadata: Metadata = {
  // Staff-only: keep it out of search engines.
  robots: { index: false, follow: false },
  title: {
    default: "Barrels sign-in",
    template: "%s | Barrels sign-in",
  },
  description: "Sign in to your Barrels account and the apps that use it.",
  icons: {
    icon: [
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
    ],
    shortcut: "/favicon.ico",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // The CSP nonce is made per request in src/proxy.ts (#2348). Reading the
  // request headers renders every route per request: a page built at deploy
  // time has no nonce, and its scripts would be blocked. The theme script is
  // the one inline script this app renders itself, so it takes the nonce.
  const requestHeaders = await headers();
  const nonce = scriptNonceFromHeaders(requestHeaders);
  const regionDefault = defaultConsentForCountry(
    requestHeaders.get("cf-ipcountry")
  );
  return (
    // next-themes sets the theme class before hydration.
    <html
      className={`barrels-theme ${manrope.variable}`}
      lang="en"
      suppressHydrationWarning
    >
      <body>
        <PublicEnvScript />
        <SkipLink />
        <Providers
          apiHost={env.NEXT_PUBLIC_POSTHOG_HOST}
          apiKey={env.NEXT_PUBLIC_POSTHOG_KEY}
          nonce={nonce}
          regionDefault={regionDefault}
        >
          {children}
        </Providers>
      </body>
    </html>
  );
}
