import type { Metadata } from "next";
import { RequestForm } from "@/components/budget/request-form";
import { LINK, ReportFrame } from "@/components/report-frame";
import { loadForm } from "@/lib/budget/data";
import { grenadaToday } from "@/lib/log-day";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Ask for a budget item" };

export default async function AskPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}/budget`;
  return (
    <ReportFrame
      load={(token) => loadForm(token, org)}
      org={org}
      part="Stores"
      path={`/${org}/budget/new`}
      title="ask for a budget item"
      what="Budget requests"
    >
      {({ access, lines }) => (
        <>
          <a className={LINK} href={base}>
            Budget requests
          </a>
          <h1 className="text-2xl font-semibold">Ask for a budget item</h1>
          {access.can_write_budget_requests ? (
            <RequestForm
              action={`/api/org${base}/register/ask`}
              department={access.department_name}
              draft={null}
              lines={lines}
              year={grenadaToday().slice(0, 4)}
            />
          ) : (
            <p>Asking is not part of your role. Ask an administrator.</p>
          )}
        </>
      )}
    </ReportFrame>
  );
}
