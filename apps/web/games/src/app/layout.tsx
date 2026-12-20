import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { env } from "@/env";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(env.GAMES_SITE_URL),
  title: { default: "Barrels Games", template: "%s | Barrels Games" },
  description: "Games from Barrels, starting with Barrels Bingo.",
  openGraph: { siteName: "Barrels Games", type: "website" },
};

export const viewport: Viewport = {
  colorScheme: "light dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html className="h-full antialiased" lang="en">
      <body className="bg-background text-foreground flex min-h-full flex-col">
        {children}
      </body>
    </html>
  );
}
