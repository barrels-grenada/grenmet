import type { Metadata } from "next";
import { ApplicationForm } from "@/components/passes/application-form";
import { PassState } from "@/components/passes/pass-state";
import { LINK, ReportFrame } from "@/components/report-frame";
import { loadApply, PASS_CONFLICT } from "@/lib/passes/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Correct the application" };

export default async function CorrectPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const base = `/${encodeURIComponent(org)}/passes`;
  return (
    <ReportFrame
      load={(token) => loadApply(token, org, id)}
      org={org}
      part="Passes"
      path={`/${org}/passes/${id}/correct`}
      title="correct the application"
      what="Your application"
      words={{ "pass-correct": { conflict: PASS_CONFLICT } }}
    >
      {(data, organisationName) =>
        data.about ? (
          <>
            <a className={LINK} href={base}>
              Passes
            </a>
            <h1 className="text-2xl font-semibold">Correct the application</h1>
            <PassState pass={data.about} />
            {data.about.status === "changes_requested" ? (
              <ApplicationForm
                action={data.about.action}
                api={`/api/org${base}/${encodeURIComponent(id)}/correct`}
                button="Send it again"
                data={data}
                organisationName={organisationName}
                previous={data.about.previous_id}
              />
            ) : (
              <p>There is nothing to correct on this application now.</p>
            )}
          </>
        ) : null
      }
    </ReportFrame>
  );
}
