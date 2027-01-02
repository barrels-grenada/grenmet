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
  // A member recorded as under 13 is counted and never identified (ADR-0085).
  const under13 = session?.recordedUnder13 === true;
  const analytics = {
    privacyHref: "/privacy",
    // The opaque Barrels user ID only (#3999); null when signed out.
    userId: under13 ? null : (session?.userId ?? null),
    countOnly: under13,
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
