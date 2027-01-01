import { OfflineShell } from "@barrelsgd/pwa-kit/components/offline-shell";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { env } from "@/env";
import "@/styles/app.css";

export const metadata: Metadata = {
  metadataBase: new URL(env.SITE_URL),
  title: "Barrels Parking",
  applicationName: "Barrels Parking",
  appleWebApp: {
    capable: true,
    title: "Parking",
    statusBarStyle: "default",
  },
  icons: {
    icon: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
  // A staff tool: nothing here is for search engines.
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0e0e0f" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html className="pwa-base-light h-full antialiased" lang="en">
      <body className="font-sans">
        <OfflineShell app="carpark" enabled={env.OFFLINE_SHELL} />
        {children}
      </body>
    </html>
  );
}
