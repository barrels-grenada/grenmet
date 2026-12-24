import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import type { GuidanceOrganisationPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import Link from "next/link";
import { BasicHome } from "@/components/basic-home";
import { NoOrganisationNotice } from "@/components/no-access-notice";
import { Overview } from "@/components/overview";
import { PageAge } from "@/components/page-age";
import { listMyOrganisations } from "@/lib/api";
import { loadBasicHome } from "@/lib/load-basic-home";
import { loadOverview } from "@/lib/load-overview";
import { chooseOrganisation } from "@/lib/organisations";
import { getSession } from "@/lib/session";
import { ALERTS_URL } from "@/lib/weather-links";

export const metadata: Metadata = {
  // Absolute: the layout's "%s | GMS Pro" template would repeat the name.
  title: { absolute: "GMS Pro" },
  description:
    "Warnings, forecasts and model guidance for Grenada, Carriacou and Petite Martinique.",
};

export const dynamic = "force-dynamic";

export default async function Home() {
  const session = await getSession();
  if (!session) return <SignInWelcome />;
  const organisations = await listMyOrganisations(session.accessToken);
  const organisation = chooseOrganisation(organisations, null);
  if (!organisation?.entitled) {
    const weather = await loadBasicHome();
    return <BasicHome {...weather} />;
  }

  const overview = await loadOverview(session.accessToken, organisation.id);
  return (
    <>
      <PageHeader
        description={`${organisation.name} · ${overview.run?.pointName ?? "GMS Pro"}`}
        title="Overview"
      />
      <Overview {...overview} />
      <OrganisationList organisations={organisations} />
      <PageAge readAt={overview.now} />
    </>
  );
}

function SignInWelcome() {
  return (
    <>
      <section className="space-y-3">
        <h1 className="text-3xl font-semibold">GMS Pro</h1>
        <p className="text-muted-foreground max-w-2xl">
          Sign in to read GMS warnings and the official forecast.
        </p>
        <p
          className="bg-muted max-w-2xl rounded-md border px-3 py-2 text-sm"
          role="note"
        >
          Pro also shows weather models. This is raw model guidance, not an
          official GMS forecast.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">How access works</h2>
        <ol className="max-w-2xl list-decimal space-y-1 pl-5 text-sm">
          <li>Sign in with your Barrels account.</li>
          <li>
            An owner or admin can ask GMS for Pro access for your organisation.
          </li>
          <li>
            GMS reviews the request. Once approved, every member of the
            organisation can read the meteograms.
          </li>
        </ol>
      </section>

      <div className="flex flex-wrap items-center gap-4">
        <a
          className="bg-primary text-primary-foreground inline-block rounded-md px-4 py-2 text-sm"
          href="/auth/start"
        >
          Sign in to get started
        </a>
        <a className="text-sm underline underline-offset-4" href={ALERTS_URL}>
          Read warnings without signing in
        </a>
      </div>
    </>
  );
}

function OrganisationList({
  organisations,
}: Readonly<{ organisations: readonly GuidanceOrganisationPublic[] }>) {
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">Your organisations</h2>
      {organisations.length === 0 ? (
        <NoOrganisationNotice />
      ) : (
        <>
          <ul className="divide-y rounded-md border">
            {organisations.map((organisation) => (
              <li
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                key={organisation.id}
              >
                <span>{organisation.name}</span>
                {organisation.entitled ? (
                  <Link
                    className="text-sm underline underline-offset-4"
                    href={`/meteogram?org=${encodeURIComponent(organisation.id)}`}
                  >
                    Open meteogram
                  </Link>
                ) : (
                  <Link
                    className="text-sm underline underline-offset-4"
                    href={`/access?org=${encodeURIComponent(organisation.id)}`}
                  >
                    {organisation.request_status === "pending"
                      ? "Request pending"
                      : "Request access"}
                  </Link>
                )}
              </li>
            ))}
          </ul>
          {organisations.some((organisation) => !organisation.entitled) && (
            <p className="text-muted-foreground text-sm">
              An owner or admin can ask GMS to enable the dashboard for the
              organisation on the{" "}
              <Link className="underline underline-offset-4" href="/access">
                Access page
              </Link>
              . GMS reviews the request.
            </p>
          )}
        </>
      )}
    </section>
  );
}
