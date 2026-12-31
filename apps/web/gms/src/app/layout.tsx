import { PreferencesStoreProvider } from "@barrelsgd/theme/components/preferences-provider";
import { ThemeBootScript } from "@barrelsgd/theme/components/theme-boot";
import { PREFERENCE_DEFAULTS } from "@barrelsgd/theme/lib/preferences-config";
import { PostHogProvider } from "@barrelsgd/ui/components/posthog-provider";
import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";
import type { Viewport } from "next";
import { Barlow_Condensed, Cabin, Noto_Sans } from "next/font/google";
import { Footer } from "@/components/footer";
import { Header } from "@/components/header";
import { KeepCurrent } from "@/components/keep-current";
import { UnitsBootScript } from "@/components/units-boot-script";
import { fetchActiveAlerts } from "@/lib/cap";
import { fetchGreenStatus } from "@/lib/green-status";
import "./globals.css";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import { SITE_METADATA } from "@/lib/site-metadata";

// `fallback` in both faces: the size-adjusted fallback is a local Arial, and a device
// without Arial (Android phones) falls through it. Without a general family at the
// end the first view showed the browser's serif. Written out twice, because next/font
// takes literal values only.
//
// `optional`, not `swap`: body text reflows when a late font swaps in (wrapped table
// rows moved the page by 0.4 CLS on /alerts/tsunami). The face is preloaded, so it
// is used whenever it arrives within the first moments; otherwise this view keeps
// the size-adjusted fallback and the font is cached for the next one.
const notoSans = Noto_Sans({
  subsets: ["latin"],
  variable: "--font-noto-sans",
  display: "optional",
  fallback: ["system-ui", "sans-serif"],
});

// GMS heading face (--gm-font-heading in the GMS foundation).
const cabin = Cabin({
  display: "swap",
  subsets: ["latin"],
  variable: "--font-cabin",
  fallback: ["system-ui", "sans-serif"],
});

// Bold sky display face: large numerals only.
const barlowCondensed = Barlow_Condensed({
  subsets: ["latin"],
  weight: ["600", "700"],
  variable: "--font-barlow-condensed",
  display: "swap",
  fallback: ["system-ui", "sans-serif"],
});

/** The public site opens in light until a visitor switches to dark (#1001). */
const THEME_DEFAULTS = { theme_mode: "light" } as const;

export const metadata = SITE_METADATA;

/** The phone's own bar takes the header's navy (`--gm-navy`), light and dark. */
export const viewport: Viewport = { themeColor: "#150578" };

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Not awaited: the page renders at once and the masthead's warning status
  // streams in when the feed answers. React cache in lib/cap shares this
  // request with the weather surface.
  // Warnings and the outlook's Green counts are separate promises: a slow
  // outlook never holds back the warnings, which show as soon as they arrive.
  const alerts = fetchActiveAlerts();
  const green = fetchGreenStatus();
  const readAt = Date.now();

  return (
    // gm-site scopes the GMS dark palette (packages/gms foundation) to this
    // app; the boot script sets `dark` before paint, hence the warning opt-out.
    <html
      className={`gm-site ${notoSans.variable} ${barlowCondensed.variable} ${cabin.variable}`}
      data-theme-mode={THEME_DEFAULTS.theme_mode}
      lang="en"
      suppressHydrationWarning
    >
      <head>
        <PublicEnvScript />
        <ThemeBootScript defaults={THEME_DEFAULTS} />
        <UnitsBootScript />
      </head>
      <body className="bg-background text-foreground flex min-h-screen flex-col font-sans">
        <SkipLink />
        <PostHogProvider app="gms" privacyHref="/privacy">
          <PreferencesStoreProvider
            contentLayout={PREFERENCE_DEFAULTS.content_layout}
            font={PREFERENCE_DEFAULTS.font}
            navbarStyle={PREFERENCE_DEFAULTS.navbar_style}
            themeMode={THEME_DEFAULTS.theme_mode}
            themePreset={PREFERENCE_DEFAULTS.theme_preset}
          >
            <KeepCurrent alerts={alerts} readAt={readAt} />
            <Header alerts={alerts} green={green} />
            <main
              className="flex-1 outline-none"
              id={MAIN_CONTENT_ID}
              tabIndex={-1}
            >
              {children}
            </main>
            <Footer />
          </PreferencesStoreProvider>
        </PostHogProvider>
      </body>
    </html>
  );
}
