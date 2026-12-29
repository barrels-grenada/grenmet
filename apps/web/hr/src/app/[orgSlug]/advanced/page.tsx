import type { Metadata, Route } from "next";
import Link from "next/link";
import { NoAccess } from "@/components/no-access";
import {
  AllOrganisationsLink,
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { env } from "@/env";
import { ADVANCED_LINKS, portalHref } from "@/lib/advanced-links";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = {
  title: "Advanced",
};

export const dynamic = "force-dynamic";

interface AdvancedProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * The advanced HR settings at `/<orgSlug>/advanced`. Each one links to its
 * current screen in GMS Admin, which keeps enforcing its own
 * permissions. The slug is checked against the person's own list first.
 */
export default async function AdvancedPage({ params }: AdvancedProps) {
  const { orgSlug } = await params;
  const session = await requireSession(`/${orgSlug}/advanced`);
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);

  if (access.state === "unavailable") {
    return (
      <OrganisationPage account={session.userId}>
        <p className="text-muted-foreground" role="alert">
          We could not load this organisation just now. Refresh the page to try
          again.
        </p>
      </OrganisationPage>
    );
  }

  if (access.state === "no-access") {
    return (
      <OrganisationPage account={session.userId}>
        <NoAccess account={session.userId} />
      </OrganisationPage>
    );
  }

  if (access.state === "not-granted") {
    return (
      <OrganisationPage account={session.userId}>
        <NotGrantedOrganisation count={access.organisations.length} />
      </OrganisationPage>
    );
  }

  const { organisation, organisations } = access;

  return (
    <OrganisationPage account={session.userId}>
      <AllOrganisationsLink count={organisations.length} />
      <header className="space-y-1">
        <p className="text-muted-foreground text-sm font-medium">
          {organisation.name}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">Advanced</h1>
        <p className="text-muted-foreground text-sm">
          These screens are still in GMS Admin. They open there and check your
          access again. Setting up a new organisation? Start with{" "}
          <Link
            className="underline underline-offset-4"
            href={`/${organisation.slug}/setup` as Route}
          >
            the new setup checklist
          </Link>
          .
        </p>
      </header>
      <ul className="space-y-4">
        {ADVANCED_LINKS.map((link) => {
          const href = portalHref(env.GAA_ADMIN_APP_URL, link.path);
          return (
            <li className="space-y-1" key={link.path}>
              {href ? (
                <a
                  className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
                  href={href}
                >
                  {link.label}
                </a>
              ) : (
                <span className="font-medium">{link.label}</span>
              )}
              <p className="text-muted-foreground text-sm">
                {link.description}
              </p>
            </li>
          );
        })}
      </ul>
    </OrganisationPage>
  );
}
