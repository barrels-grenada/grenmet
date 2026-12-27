import "./globals.css";
import { SkipLink } from "@barrelsgd/ui/components/ui/skip-link";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { env } from "@/env";

// Manrope, the Barrels "Plain" face, self-hosted (OFL licence beside the file).
const manrope = localFont({
  src: "../fonts/manrope-latin-wght.woff2",
  display: "swap",
  variable: "--font-manrope",
  fallback: ["system-ui", "sans-serif"],
  weight: "200 800",
});

export const metadata: Metadata = {
  metadataBase: new URL(env.LEARN_SITE_URL),
  title: { default: "Barrels Learn", template: "%s | Barrels Learn" },
  description:
    "Free short lessons in CSEC Mathematics, CSEC Social Studies, CSEC Information Technology and Grenadian Creole.",
  openGraph: { siteName: "Barrels Learn", type: "website" },
};

export const viewport: Viewport = {
  colorScheme: "light dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html className={`${manrope.variable} h-full antialiased`} lang="en">
      <body className="bg-background text-foreground flex min-h-full flex-col font-sans">
        <SkipLink />
        {children}
      </body>
    </html>
  );
}
