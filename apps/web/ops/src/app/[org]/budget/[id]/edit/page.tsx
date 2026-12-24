import type { Metadata } from "next";
import { RequestForm } from "@/components/budget/request-form";
import { LINK, ReportFrame } from "@/components/report-frame";
import { loadForm } from "@/lib/budget/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Change a budget request" };

export default async function ChangePage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const page = `/${encodeURIComponent(org)}/budget/${encodeURIComponent(id)}`;
  return (
    <ReportFrame
      load={(token) => loadForm(token, org, id)}
      org={org}
      part="Stores"
      path={`/${org}/budget/${id}/edit`}
      title="change a budget request"
      what="Budget requests"
    >
      {({ access, draft, lines }) => (
        <>
          <a className={LINK} href={page}>
            The request
          </a>
          <h1 className="text-2xl font-semibold">Change the draft</h1>
          {draft?.can_edit ? (
            <RequestForm
              action={`/api/org${page}/change`}
              department={access.department_name}
              draft={draft}
              lines={lines}
              year={String(draft.budget_year)}
            />
          ) : (
            <p>This request cannot be changed now.</p>
          )}
        </>
      )}
    </ReportFrame>
  );
}
