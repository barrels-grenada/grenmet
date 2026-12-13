import "./globals.css";

import { PreferencesStoreProvider } from "@barrelsgd/theme/components/preferences-provider";
import { ThemeBootScript } from "@barrelsgd/theme/components/theme-boot";
import { PREFERENCE_DEFAULTS } from "@barrelsgd/theme/lib/preferences-config";
import { PostHogProvider } from "@barrelsgd/ui/components/posthog-provider";
import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";
import { scriptNonceFromHeaders } from "@barrelsgd/ui/lib/content-security-policy";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { ApiProvider } from "@/components/providers/ApiProvider";
import { AppToaster } from "@/components/providers/app-toaster";
import { MotionProvider } from "@/components/providers/motion-provider";
import { env } from "@/lib/env";
import { fontVars } from "@/lib/fonts/registry";
import { QueryProvider } from "@/providers/QueryProvider";

export const metadata: Metadata = {
  // Staff-only: keep it out of search engines.
  robots: { index: false, follow: false },
  title: {
    default: "Grenada Meteorological Service",
    template: "%s | Grenada Meteorological Service",
  },
  description: "Your weather dashboard description",
  icons: {
    icon: [
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
    ],
    shortcut: "/favicon.ico",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // The CSP nonce is made per request in src/proxy.ts (#2348, NONCE_APPS).
  // Reading the request headers renders every route per request, and the
  // theme boot script is the inline script this app renders itself, so it
  // takes the nonce.
  const nonce = scriptNonceFromHeaders(await headers());
  const {
    theme_mode,
    theme_preset,
    content_layout,
    font,
    navbar_style,
    sidebar_variant,
    sidebar_collapsible,
  } = PREFERENCE_DEFAULTS;

  return (
    <html
      className={fontVars}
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
        <PublicEnvScript />
        {/* Applies theme/layout prefs before hydration to avoid flicker (see @barrelsgd/theme). */}
        <ThemeBootScript nonce={nonce} />
      </head>
      <body>
        <PostHogProvider
          apiHost={env.NEXT_PUBLIC_POSTHOG_HOST}
          apiKey={env.NEXT_PUBLIC_POSTHOG_KEY}
        >
          <PreferencesStoreProvider
            contentLayout={content_layout}
            font={font}
            navbarStyle={navbar_style}
            themeMode={theme_mode}
            themePreset={theme_preset}
          >
            <MotionProvider>
              <QueryProvider>
                <ApiProvider>{children}</ApiProvider>
              </QueryProvider>
            </MotionProvider>
            <AppToaster />
          </PreferencesStoreProvider>
        </PostHogProvider>
      </body>
    </html>
  );
}
