import { PostHogProvider } from "@barrelsgd/ui/components/posthog-provider";
import { SkipLink } from "@barrelsgd/ui/components/ui/skip-link";
import { allHurricanepages } from "content-collections";
import type { Metadata } from "next";
import { Noto_Sans } from "next/font/google";

import { Providers } from "@/app/providers";
import { Layout } from "@/components/Layout";
import type { Section } from "@/components/SectionProvider";

import "@/styles/tailwind.css";
import { env } from "@/lib/env";

const notoSans = Noto_Sans({
  subsets: ["latin"],
  variable: "--font-noto-sans",
  fallback: ["system-ui", "sans-serif"],
  display: "swap",
});

export const metadata: Metadata = {
  // Absolute base for share-preview links; set per environment at build time.
  metadataBase: new URL(env.NEXT_PUBLIC_SITE_URL),
  title: {
    template: "%s - Barrels Documentation",
    default: "Barrels Documentation",
  },
  icons: {
    icon: [
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
    ],
    shortcut: "/favicon.ico",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const allSections: Record<string, Section[]> = Object.fromEntries(
    allHurricanepages.map((page) => {
      const path = page._meta.path.replaceAll("\\", "/");
      const pathname = path === "index" ? "/" : `/${path}`;
      return [pathname, page.sections];
    })
  );

  return (
    <html
      className={`${notoSans.variable} h-full`}
      lang="en"
      suppressHydrationWarning
    >
      <body className="bg-background flex min-h-full antialiased">
        {/* First in the page, so the first Tab stop is the skip link (WCAG 2.4.1). */}
        <SkipLink />
        <PostHogProvider app="docs">
          <Providers>
            <div className="w-full">
              {/* The server picks the year: a page built last year must match its own text. */}
              <Layout allSections={allSections} year={new Date().getFullYear()}>
                {children}
              </Layout>
            </div>
          </Providers>
        </PostHogProvider>
      </body>
    </html>
  );
}
