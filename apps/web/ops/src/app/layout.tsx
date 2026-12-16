import "./globals.css";
import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";
import { SkipLink } from "@barrelsgd/ui/components/ui/skip-link";
import type { Metadata } from "next";
import { Noto_Sans } from "next/font/google";
import { connection } from "next/server";

const notoSans = Noto_Sans({
  display: "swap",
  subsets: ["latin"],
  variable: "--font-noto-sans",
});

export const metadata: Metadata = {
  title: { default: "Ops", template: "%s | Ops" },
  description: "The live operations picture for your organisation.",
  // Behind sign-in: keep the shell out of search engines.
  robots: { index: false, follow: false },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Render every route per request: the CSP nonce is made per request in
  // src/proxy.ts, the picture is live and the session is read on the server.
  await connection();
  return (
    <html className={notoSans.variable} lang="en">
      <body className="bg-background text-foreground min-h-screen antialiased">
        <PublicEnvScript />
        <SkipLink />
        {children}
      </body>
    </html>
  );
}
