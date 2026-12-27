import { PostHogProvider } from "@barrelsgd/ui/components/posthog-provider";
import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";
import type { Metadata } from "next";
import { Overpass } from "next/font/google";
import { DraftNotice } from "@/components/draft-notice";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import "./globals.css";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import { env, IS_DRAFT_SITE } from "@/lib/env";

const overpass = Overpass({
  subsets: ["latin"],
  variable: "--font-overpass",
  fallback: ["system-ui", "sans-serif"],
  display: "swap",
});

export const metadata: Metadata = {
  // Absolute base for share-preview links; set per environment at build time.
  metadataBase: new URL(env.NEXT_PUBLIC_SITE_URL),
  title: {
    default:
      "Grenada Airports Authority — Gateway to the Spice of the Caribbean",
    template: "%s | Grenada Airports Authority",
  },
  description:
    "Flight information, travel guidance and services for Maurice Bishop International Airport (GND) and Herbert A. Blaize Airport, Carriacou (CRU) — connecting you to Grenada and beyond.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      className={overpass.variable}
      lang="en"
      style={{ colorScheme: "light" }}
    >
      <body className="bg-background text-foreground min-h-screen font-sans text-[17px] leading-normal antialiased">
        <PublicEnvScript />
        <PostHogProvider app="mbia" privacyHref="/privacy">
          <SkipLink />
          {IS_DRAFT_SITE ? <DraftNotice /> : null}
          <SiteHeader />
          <main className="outline-none" id={MAIN_CONTENT_ID} tabIndex={-1}>
            {children}
          </main>
          <SiteFooter />
        </PostHogProvider>
      </body>
    </html>
  );
}
