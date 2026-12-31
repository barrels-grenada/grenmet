import { cn } from "@barrelsgd/ui/lib/utils";
import type { Metadata } from "next";
import { Inter } from "next/font/google";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { Providers } from "@/app/providers";
import { env } from "@/env";
import "@/styles/tailwind.css";

const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-inter",
  fallback: ["system-ui", "sans-serif"],
});

// Both faces are preloaded because both are in the first screen on every
// page: the display face sets the headline (and the 404 page), Inter the intro
// and post text. The display face is a 32 KB cut of a larger font with its
// unused width and italic axes removed: see src/fonts/README.md.
const displayFont = localFont({
  src: "../fonts/commit-display.var.woff2",
  display: "swap",
  variable: "--font-commit-display",
  fallback: ["system-ui", "sans-serif"],
  weight: "200 900",
});

export const metadata: Metadata = {
  metadataBase: new URL(env.COMMIT_SITE_URL),
  title: "Commit — How Barrels Grenada builds its platform",
  description:
    "Technical notes from Barrels Grenada: what each release changes, why, and how it was built.",
  alternates: {
    types: { "application/rss+xml": "/feed.xml" },
  },
  openGraph: { siteName: "Commit", type: "website" },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      className={cn("h-full antialiased", inter.variable, displayFont.variable)}
      lang="en"
      suppressHydrationWarning
    >
      <body className="flex min-h-full flex-col bg-white dark:bg-gray-950">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
