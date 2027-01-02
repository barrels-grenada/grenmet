import "./globals.css";
import { ConsentPrompt } from "@barrelsgd/ui/components/consent-prompt";
import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";
import { ThemeProvider } from "@barrelsgd/ui/components/theme-provider";
import { SkipLink } from "@barrelsgd/ui/components/ui/skip-link";
import { defaultConsentForCountry } from "@barrelsgd/ui/lib/consent";
import { scriptNonceFromHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import type { Metadata } from "next";
import localFont from "next/font/local";
import { headers } from "next/headers";
import { SignInCompletedMarker } from "@/components/sign-in-completed-marker";

// Manrope, the Barrels "Plain" brand face, self-hosted (font-src 'self'; OFL
// licence beside the file). globals.css points the account font token at it.
const manrope = localFont({
  src: "../fonts/manrope-latin-wght.woff2",
  display: "swap",
  variable: "--font-manrope",
  fallback: ["system-ui", "sans-serif"],
  weight: "200 800",
});

export const metadata: Metadata = {
  title: {
    default: "Your Barrels account",
    template: "%s | Barrels account",
  },
  description: "Manage your Barrels account, by Barrels Grenada.",
  // A personal page for each signed-in person: never indexed.
  robots: { index: false, follow: false },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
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
      <body className="bg-background text-foreground min-h-screen font-sans antialiased">
        <PublicEnvScript />
        <SignInCompletedMarker />
        <SkipLink />
        <ThemeProvider nonce={nonce}>
          {children}
          <ConsentPrompt
            privacyHref="https://barrels.gd/privacy"
            regionDefault={regionDefault}
          />
        </ThemeProvider>
      </body>
    </html>
  );
}
