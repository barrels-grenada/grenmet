import "./globals.css";
import { PreferencesStoreProvider } from "@barrelsgd/theme/components/preferences-provider";
import { ThemeBootScript } from "@barrelsgd/theme/components/theme-boot";
import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";
import { scriptNonceFromHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import type { Metadata } from "next";
import { Cabin, Noto_Sans } from "next/font/google";
import { headers } from "next/headers";
import { connection } from "next/server";
import { DISPLAY_DEFAULTS } from "@/lib/display-defaults";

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
  title: {
    default: "GMS Pro",
    template: "%s | GMS Pro",
  },
  description:
    "Raw model guidance for Grenada, from the Grenada Meteorological Service.",
  // Customer service behind sign-in: keep the shell out of search engines.
  robots: { index: false, follow: false },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // The CSP nonce is made per request in src/proxy.ts (#2348). A page built at
  // deploy time has no nonce, and its scripts would be blocked, so render
  // every route per request.
  await connection();
  // The theme boot script is inline, so it carries the request's CSP nonce.
  const nonce = scriptNonceFromHeaders(await headers());
  const {
    content_layout,
    font,
    navbar_style,
    sidebar_collapsible,
    sidebar_variant,
    theme_mode,
    theme_preset,
  } = DISPLAY_DEFAULTS;
  // Light only (src/lib/display-defaults.ts). The admin shell draws its own skip
  // link; the signed-out header, sign-in, not-found and error pages draw theirs,
  // so there is never more than one.
  return (
    <html
      className={`${notoSans.variable} ${cabin.variable}`}
      data-content-layout={content_layout}
      data-font={font}
      data-navbar-style={navbar_style}
      data-sidebar-collapsible={sidebar_collapsible}
      data-sidebar-variant={sidebar_variant}
      data-theme-mode={theme_mode}
      data-theme-preset={theme_preset}
      lang="en"
      suppressHydrationWarning
    >
      <head>
        <ThemeBootScript defaults={DISPLAY_DEFAULTS} nonce={nonce} />
      </head>
      <body className="bg-background text-foreground min-h-screen antialiased">
        <PublicEnvScript />
        <PreferencesStoreProvider
          contentLayout={content_layout}
          font={font}
          navbarStyle={navbar_style}
          themeMode={theme_mode}
          themePreset={theme_preset}
        >
          {children}
        </PreferencesStoreProvider>
      </body>
    </html>
  );
}
