import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { Metadata } from "next";
import { Inter, Manrope } from "next/font/google";
import type { ReactNode } from "react";
import { Providers } from "@/app/providers";
import { DraftNotice } from "@/components/draft-notice";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { env, IS_DRAFT_SITE } from "@/env";
import { SITE_NAME } from "@/lib/site";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-inter",
  fallback: ["system-ui", "sans-serif"],
});

const manrope = Manrope({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-manrope",
  fallback: ["system-ui", "sans-serif"],
});

export const metadata: Metadata = {
  metadataBase: new URL(env.GAA_SITE_URL),
  title: { default: SITE_NAME, template: `%s | ${SITE_NAME}` },
  ...(env.GAA_LAUNCHED ? {} : { robots: { index: false, follow: false } }),
};

export default function RootLayout({
  children,
}: {
  readonly children: ReactNode;
}) {
  return (
    <html
      className={cn(inter.variable, manrope.variable)}
      lang="en"
      suppressHydrationWarning
    >
      <body className="bg-background text-foreground flex min-h-dvh flex-col font-sans antialiased">
        <Providers>
          <SkipLink />
          {IS_DRAFT_SITE ? <DraftNotice /> : null}
          <SiteHeader />
          <main
            className="flex-1 outline-none"
            id={MAIN_CONTENT_ID}
            tabIndex={-1}
          >
            {children}
          </main>
          <SiteFooter />
        </Providers>
      </body>
    </html>
  );
}
