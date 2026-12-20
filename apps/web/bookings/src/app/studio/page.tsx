import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { BarrelsSetsYouUp } from "@/components/studio/barrels-sets-you-up";
import { StudioAlert } from "@/components/studio/studio-alert";
import { StudioPlainFrame } from "@/components/studio/studio-shell";
import { CARD, CARD_LINK, PRIMARY_ACTION } from "@/components/studio/studio-ui";
import { getSignupStatus } from "@/lib/business-signup";
import { requireSession } from "@/lib/session";
import { listMyOrganisations } from "@/lib/studio-api";
import { guarded } from "@/lib/studio-page";

export const metadata: Metadata = {
  title: "Your businesses",
};

const ROLE_LABEL: Record<string, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

/**
 * Organisation picker. One business goes straight to its agenda. None offers
 * Start your business while self sign-up is on (#2048), or says how Barrels
 * sets a business up while it is off, and how to join one that exists. The id
 * comes from the person's own list, never the URL.
 */
export default async function StudioPage() {
  const session = await requireSession("/studio");
  const result = await guarded(
    () => listMyOrganisations(session.accessToken),
    "/studio"
  );

  if (!result.ok) {
    return (
      <StudioPlainFrame userName={session.name}>
        <StudioAlert failure={result.failure} />
      </StudioPlainFrame>
    );
  }
  const organisations = result.value;

  if (organisations.length === 1 && organisations[0]) {
    redirect(`/studio/${organisations[0].slug}`);
  }

  if (organisations.length === 0) {
    const signup = await getSignupStatus();
    return (
      <StudioPlainFrame userName={session.name}>
        <div className="space-y-6">
          {signup.enabled ? (
            <section className={`${CARD} space-y-4`}>
              <h1 className="text-foreground text-2xl font-bold text-balance">
                Start taking bookings online
              </h1>
              <p className="text-foreground/80">
                Set up your business in a few minutes: your own booking page,
                your services and prices, and your hours. Free for{" "}
                {signup.trialDays} days, and nothing is public until you open
                it.
              </p>
              <Link className={PRIMARY_ACTION} href="/studio/signup">
                Start your business
              </Link>
            </section>
          ) : (
            <>
              <h1 className="text-foreground text-2xl font-bold">
                You are not part of a business yet
              </h1>
              <BarrelsSetsYouUp />
            </>
          )}
          <section
            aria-labelledby="joining-heading"
            className={`${CARD} space-y-3`}
          >
            <h2
              className="text-foreground text-lg font-semibold"
              id="joining-heading"
            >
              Joining a business that is already here?
            </h2>
            <p className="text-foreground/80">
              Ask its owner to invite <span>{session.email}</span>, then refresh
              this page.
            </p>
            <Link className={CARD_LINK} href="/">
              See how Barrels Bookings works
            </Link>
          </section>
        </div>
      </StudioPlainFrame>
    );
  }

  return (
    <StudioPlainFrame userName={session.name}>
      <div className="space-y-6">
        <PageHeader title="Choose a business" />
        <ul className="grid gap-3 sm:grid-cols-2">
          {organisations.map((organisation) => (
            <li key={organisation.id}>
              <Link
                className={`${CARD} hover:bg-muted active:bg-muted focus-visible:outline-ring flex min-h-14 flex-col gap-1 transition-colors duration-[120ms] focus-visible:outline-2 focus-visible:outline-offset-2`}
                href={{ pathname: `/studio/${organisation.slug}` }}
              >
                <span className="text-foreground font-semibold">
                  {organisation.name}
                </span>
                <span className="text-foreground/80 text-sm">
                  {ROLE_LABEL[organisation.role] ?? organisation.role}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </StudioPlainFrame>
  );
}
