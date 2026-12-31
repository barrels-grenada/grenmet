import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";
import type { Metadata } from "next";
import "./globals.css";
import { Bricolage_Grotesque, Inter, Noto_Sans } from "next/font/google";
import { env } from "@/env";
import { DISPLAY_DEFAULTS } from "@/lib/display-defaults";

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

const bricolage = Bricolage_Grotesque({
  subsets: ["latin"],
  variable: "--font-bricolage",
  fallback: ["system-ui", "sans-serif"],
  display: "swap",
});

export const metadata: Metadata = {
  // Absolute base for share-preview links; set per environment at build time.
  metadataBase: new URL(env.NEXT_PUBLIC_SITE_URL),
  title: {
    default: "Barrels Events — What's on in Grenada",
    template: "%s | Barrels Events",
  },
  description:
    "Every event in Grenada, Carriacou and Petite Martinique — fetes, meetups, food, sport and culture — plus the groups and people behind them.",
  openGraph: {
    siteName: "Barrels Events",
    locale: "en_GB",
    type: "website",
  },
  twitter: { card: "summary" },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    // The data attributes are the organiser console's light-only display
    // defaults (lib/display-defaults.ts), so its shell is laid out right even
    // before, or without, the theme boot script. The public site ignores them.
    <html
      className={`${notoSans.variable} ${inter.variable} ${bricolage.variable}`}
      data-content-layout={DISPLAY_DEFAULTS.content_layout}
      data-font={DISPLAY_DEFAULTS.font}
      data-navbar-style={DISPLAY_DEFAULTS.navbar_style}
      data-sidebar-collapsible={DISPLAY_DEFAULTS.sidebar_collapsible}
      data-sidebar-variant={DISPLAY_DEFAULTS.sidebar_variant}
      data-theme-mode={DISPLAY_DEFAULTS.theme_mode}
      data-theme-preset={DISPLAY_DEFAULTS.theme_preset}
      lang="en"
      suppressHydrationWarning
    >
      <body className="bg-background text-foreground min-h-screen font-sans antialiased">
        <PublicEnvScript />
        {children}
      </body>
    </html>
  );
}
