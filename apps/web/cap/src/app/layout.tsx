import "./globals.css";
import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";

import type { Metadata, Viewport } from "next";
import { Cabin, Noto_Sans } from "next/font/google";
import { env } from "@/lib/env";

// GMS heading face (--gm-font-heading in the GMS foundation).
const cabin = Cabin({
  display: "swap",
  subsets: ["latin"],
  variable: "--font-cabin",
  fallback: ["system-ui", "sans-serif"],
});

// The brand font: --brand-font-sans resolves to --font-noto-sans, so without
// this load every device fell back to its own system font.
const notoSans = Noto_Sans({
  display: "swap",
  subsets: ["latin"],
  variable: "--font-noto-sans",
  fallback: ["system-ui", "sans-serif"],
});

export const metadata: Metadata = {
  description:
    "Official weather alerts for Grenada, Carriacou and Petite Martinique, issued by the Grenada Meteorological Service.",
  metadataBase: new URL(env.NEXT_PUBLIC_SITE_URL),
  title: {
    default: "Grenada weather alerts | Grenada Meteorological Service",
    template: "%s | Grenada weather alerts",
  },
};

export const viewport: Viewport = {
  initialScale: 1,
  width: "device-width",
};

/**
 * Document shell only. The public pages add their header and footer in
 * `(public)/layout.tsx`; the staff warning desk has its own in `desk/layout.tsx`.
 * Nothing here reads cookies or headers, so public pages stay edge-cacheable.
 */
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      className={`gm-site ${notoSans.variable} ${cabin.variable}`}
      lang="en"
      suppressHydrationWarning
    >
      <body className="bg-background text-foreground flex min-h-screen flex-col antialiased">
        <PublicEnvScript />
        {children}
      </body>
    </html>
  );
}
