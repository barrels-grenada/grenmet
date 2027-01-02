import { PostHogProvider } from "@barrelsgd/ui/components/posthog-provider";
import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";
import type { Metadata } from "next";
import { Inter, Noto_Sans } from "next/font/google";
import localFont from "next/font/local";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import "./globals.css";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import { env } from "@/lib/env";
import { IS_PREVIEW, PREVIEW_NOTICE } from "@/lib/preview";

const notoSans = Noto_Sans({
  subsets: ["latin"],
  variable: "--font-noto-sans",
  fallback: ["system-ui", "sans-serif"],
  display: "swap",
});

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  fallback: ["system-ui", "sans-serif"],
  display: "swap",
});

const sourceSerif = localFont({
  src: "./fonts/source-serif-4-latin.woff2",
  variable: "--font-source-serif",
  fallback: ["Georgia", "serif"],
  display: "swap",
  weight: "200 900",
  style: "normal",
  adjustFontFallback: "Times New Roman",
});

export const metadata: Metadata = {
  // Absolute base for share-preview links; set per environment at build time.
  metadataBase: new URL(env.NEXT_PUBLIC_SITE_URL),
  title: {
    default: "Grenada Signal — Know what is going on.",
    template: "%s | Grenada Signal",
  },
  description:
    "Clear signal through the noise: what happened, why it matters, who is affected, and what to do next. Grenada news, weather, and verification in 5 minutes.",
  openGraph: {
    siteName: "Grenada Signal",
    locale: "en_GB",
    type: "website",
  },
  twitter: { card: "summary" },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      className={`${inter.variable} ${sourceSerif.variable} ${notoSans.variable}`}
      lang="en"
      style={{ colorScheme: "light" }}
    >
      <body className="bg-background text-foreground min-h-screen font-sans antialiased">
        <PublicEnvScript />
        <PostHogProvider app="signal" detectRegion privacyHref="/privacy">
          <SkipLink />
          {IS_PREVIEW ? (
            <p className="bg-signal-gold text-signal-ink px-4 py-2 text-center text-sm font-semibold sm:px-8">
              {PREVIEW_NOTICE}
            </p>
          ) : null}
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
