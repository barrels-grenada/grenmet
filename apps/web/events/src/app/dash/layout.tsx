import { PreferencesStoreProvider } from "@barrelsgd/theme/components/preferences-provider";
import { ThemeBootScript } from "@barrelsgd/theme/components/theme-boot";
import type { Metadata } from "next";
import { DISPLAY_DEFAULTS } from "@/lib/display-defaults";

// Private to the signed-in organiser and staff: never indexed.
export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * The organiser console draws the shared admin shell, which reads the theme
 * preferences store. Only this subtree mounts it: the public site keeps its own
 * layout. Light only (`lib/display-defaults.ts`). The boot script is inline;
 * this app's policy allows inline scripts (a static CSP, no per-request nonce).
 */
export default function PrivateLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const { content_layout, font, navbar_style, theme_mode, theme_preset } =
    DISPLAY_DEFAULTS;
  return (
    <>
      <ThemeBootScript defaults={DISPLAY_DEFAULTS} />
      <PreferencesStoreProvider
        contentLayout={content_layout}
        font={font}
        navbarStyle={navbar_style}
        themeMode={theme_mode}
        themePreset={theme_preset}
      >
        {children}
      </PreferencesStoreProvider>
    </>
  );
}
