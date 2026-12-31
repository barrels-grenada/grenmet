import type { EffectiveAccess, HrMyWorkPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { AccountPage } from "@/components/account-page";
import { AppIcon } from "@/components/app-gallery/app-tile";
import { primaryButtonClass, textLinkClass } from "@/components/form-styles";
import { requireSession } from "@/lib/session";
import type { WorkApp } from "@/lib/work";
import { listMyWork, listWorkApps, readWorkAccess } from "@/lib/work";
import { abilities, seesOthersPay } from "@/lib/work-abilities";

export const metadata: Metadata = { title: "Your work" };
export const dynamic = "force-dynamic";

const PLACE = /\s+/u;

function Card({
  children,
  id,
  title,
}: {
  readonly children: ReactNode;
  readonly id: string;
  readonly title: string;
}) {
  return (
    <section
      aria-labelledby={id}
      className="border-border min-w-0 space-y-3 rounded-2xl border p-5"
    >
      <h2 className="text-foreground font-semibold wrap-anywhere" id={id}>
        {title}
      </h2>
      {children}
    </section>
  );
}

function WhereYouWork({ place }: { readonly place: HrMyWorkPublic }) {
  const job = place.position || place.grade_label;
  return (
    <Card id={`where-${place.organisation_id}`} title="Where you work">
      <p className="wrap-anywhere">
        {place.organisation_name}, {place.department_name}
      </p>
      {job ? <p className="text-muted-foreground">{job}</p> : null}
      <p className="text-muted-foreground">
        Questions? Ask{" "}
        {place.supervisor_name ?? "your administrator or supervisor"}.
      </p>
    </Card>
  );
}

function WhatYouCanDo({ access }: { readonly access: EffectiveAccess | null }) {
  const can = access ? abilities(access.permission_keys) : [];
  let body: ReactNode;
  if (!access) {
    body = (
      <p className="text-muted-foreground">
        We could not load this just now. Refresh the page to try again.
      </p>
    );
  } else if (access.is_superuser) {
    body = <p>Everything. You are an administrator.</p>;
  } else if (can.length === 0) {
    body = (
      <p className="text-muted-foreground">
        Nothing is switched on for you yet. Your administrator does that.
      </p>
    );
  } else {
    body = (
      <ul className="marker:text-primary list-disc space-y-1 pl-5">
        {can.map((words) => (
          <li key={words}>{words}</li>
        ))}
      </ul>
    );
  }
  return (
    <Card id="can-do" title="What you can do">
      {body}
      {access &&
      !access.is_superuser &&
      !seesOthersPay(access.permission_keys) ? (
        <p className="text-muted-foreground">
          You cannot see other people’s pay.
        </p>
      ) : null}
      <Link className={textLinkClass} href="/access">
        See all your access
      </Link>
    </Card>
  );
}

/** The first app is the page's one main button; the others are rows under it. */
function OpenApps({ apps }: { readonly apps: readonly WorkApp[] }) {
  const [first, ...others] = apps;
  if (!first) {
    return (
      <Link className={`${primaryButtonClass} block md:max-w-xs`} href="/">
        Go to my account
      </Link>
    );
  }
  return (
    <div className="space-y-4">
      <a
        className={`${primaryButtonClass} block md:max-w-xs`}
        href={first.href}
      >
        Open {first.name}
      </a>
      {others.length > 0 ? (
        <ul className="grid gap-2 md:grid-cols-2">
          {others.map((app) => (
            <li key={app.name}>
              <a
                className="hover:bg-muted focus-visible:ring-ring flex min-h-16 items-center gap-3 rounded-xl p-2 focus-visible:ring-2 focus-visible:outline-none"
                href={app.href}
              >
                <AppIcon meta={app.meta} name={app.name} />
                <span className="min-w-0">
                  <span className="block font-medium">{app.name}</span>
                  {app.summary ? (
                    <span className="text-muted-foreground block text-sm">
                      {app.summary}
                    </span>
                  ) : null}
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

interface PageProps {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Where the person works, whom to ask and what they can open. `?new=1` is the last
 * step of a new member of staff ("You're set"); the page stays under Organisations.
 */
export default async function WorkPage({ searchParams }: PageProps) {
  const isNew = (await searchParams).new === "1";
  const session = await requireSession(isNew ? "/work?new=1" : "/work");
  const [places, apps, access] = await Promise.all([
    listMyWork(session.accessToken),
    listWorkApps(),
    readWorkAccess(session.accessToken),
  ]);

  if (places.length === 0) {
    return (
      <AccountPage current="organisations" title="Your work">
        <p className="text-muted-foreground max-w-prose">
          No organisation has you on its staff list right now. If you just
          started, ask the person who added you.
        </p>
        <Link className={textLinkClass} href="/organisations">
          Your organisations
        </Link>
      </AccountPage>
    );
  }

  const firstName = session.name?.trim().split(PLACE)[0];
  return (
    <AccountPage
      current="organisations"
      description={
        isNew
          ? "This is your work account. You find this page again in your account, under Organisations."
          : "Where you work, and what you can do there."
      }
      step={isNew ? "Step 4 of 4" : undefined}
      title={
        isNew ? `You’re set${firstName ? `, ${firstName}` : ""}` : "Your work"
      }
    >
      <div className="grid items-start gap-4 md:grid-cols-2">
        {places.map((place) => (
          <WhereYouWork key={place.organisation_id} place={place} />
        ))}
        <WhatYouCanDo access={access} />
      </div>
      <OpenApps apps={apps} />
    </AccountPage>
  );
}
