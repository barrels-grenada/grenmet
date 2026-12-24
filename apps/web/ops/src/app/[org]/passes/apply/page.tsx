import type { PassAction } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { ApplicationForm } from "@/components/passes/application-form";
import { LINK, ReportFrame } from "@/components/report-frame";
import { loadApply, PASS_CONFLICT } from "@/lib/passes/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Apply for a pass" };

const ABOUT: ReadonlySet<unknown> = new Set<PassAction>([
  "change_details",
  "renewal",
  "replacement",
]);
const isAbout = (given: unknown): given is PassAction => ABOUT.has(given);

/** `?about=<own pass>&for=<action>` starts an application about an earlier pass. */
export default async function ApplyPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{
    about?: string | string[];
    for?: string | string[];
  }>;
}) {
  const { org } = await params;
  const asked = await searchParams;
  const action = isAbout(asked.for) ? asked.for : null;
  const about =
    action && typeof asked.about === "string" ? asked.about : undefined;
  const base = `/${encodeURIComponent(org)}/passes`;
  return (
    <ReportFrame
      load={(token) => loadApply(token, org, about)}
      org={org}
      part="Passes"
      path={`/${org}/passes/apply`}
      title="apply for a pass"
      what="Applications for a pass"
      words={{ "pass-new": { conflict: PASS_CONFLICT } }}
    >
      {(data, organisationName) => (
        <>
          <a className={LINK} href={base}>
            Passes
          </a>
          <h1 className="text-2xl font-semibold">Apply for a pass</h1>
          {data.can.has("passes.applications.submit") ? (
            <ApplicationForm
              action={about ? action : null}
              api={`/api/org${base}`}
              button="Send the application"
              data={data}
              organisationName={organisationName}
              previous={about ?? null}
            />
          ) : (
            <p>
              Applying for a pass is not part of your role. Ask an
              administrator.
            </p>
          )}
        </>
      )}
    </ReportFrame>
  );
}
