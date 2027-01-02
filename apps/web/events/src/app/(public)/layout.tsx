import { PostHogProvider } from "@barrelsgd/ui/components/posthog-provider";
import { defaultConsentForCountry } from "@barrelsgd/ui/lib/consent";
import { headers } from "next/headers";
import { BUY_BAR_SPACE_CLASS } from "@/components/discovery/buy-bar-space";
import {
  SiteBottomNav,
  SiteFooter,
  SiteHeader,
} from "@/components/site/site-chrome";
import { getViewer } from "@/data/viewer";
import { getSession } from "@/lib/session";

export default async function PublicLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const viewer = await getViewer();
  const session = await getSession();
  const analytics = {
    privacyHref: "/privacy",
    // Events cannot yet tell whether a member is 13 or over, so a signed-in
    // visit is counted and the account is not identified (ADR-0085).
    countOnly: session !== null,
    // On until declined outside the EU and UK (ADR-0075 decision 12).
    regionDefault: defaultConsentForCountry(
      (await headers()).get("cf-ipcountry")
    ),
  };

  return (
    <PostHogProvider app="events" {...analytics}>
      <SiteHeader account={session} viewer={viewer} />
      {/* The wrapper gives the footer room above a fixed phone buy bar. */}
      <div className={BUY_BAR_SPACE_CLASS}>
        <main className="max-md:standalone:pb-24 mx-auto max-w-6xl px-4 pt-6 pb-10 sm:px-6">
          {children}
        </main>
        <SiteFooter />
      </div>
      <SiteBottomNav />
    </PostHogProvider>
  );
}
