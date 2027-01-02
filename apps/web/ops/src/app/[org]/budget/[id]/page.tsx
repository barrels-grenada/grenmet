import type { BudgetRequestPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { Earlier, Steps } from "@/components/budget/history";
import { Decide, OwnSteps, Receive } from "@/components/budget/steps";
import { LINK, ReportFrame } from "@/components/report-frame";
import { loadRequest } from "@/lib/budget/data";
import { cameBack, money, stateOf } from "@/lib/budget/words";
import { when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Budget request" };

function facts(request: BudgetRequestPublic): [string, string | null][] {
  const { currency } = request;
  return [
    ["Asked by", `${request.requester_name}, ${request.department_name}`],
    ["Sent", request.submitted_at && when(request.submitted_at)],
    ["Amount asked for", money(request.requested_amount_minor, currency)],
    ["Amount in the budget", money(request.budgeted_amount_minor, currency)],
    [
      request.over_budget
        ? "Over the budget by"
        : "Difference from the entered budget amount",
      money(Math.abs(request.balance_minor), currency),
    ],
    ["Year of the budget", String(request.budget_year)],
    ["Budget line", request.budget_line],
    ["Takes the place of", request.replaces_item],
    ["Why this one instead", request.substitute_reason],
    ["Details", request.details],
    [
      "Taken over by the accounts office",
      request.received_at &&
        `${when(request.received_at)}, by ${request.received_by_name ?? "a former account"}`,
    ],
    ["Note of the accounts office", request.receipt_note],
  ];
}

function Stuck({ request }: Readonly<{ request: BudgetRequestPublic }>) {
  if (!request.nobody_can_sign) return null;
  return (
    <p className="rounded-md border px-4 py-3">
      Nobody can take the next step now.{" "}
      {request.waiting_for_deputy
        ? "It goes on when an administrator names a deputy who can sign."
        : "It goes on when an administrator gives the role to one more person."}{" "}
      The people who can do that are told.
    </p>
  );
}

export default async function RequestPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const base = `/${encodeURIComponent(org)}/budget`;
  const page = `${base}/${encodeURIComponent(id)}`;
  const api = `/api/org${page}`;
  return (
    <ReportFrame
      load={(token) => loadRequest(token, org, id)}
      org={org}
      part="Stores"
      path={`/${org}/budget/${id}`}
      title="budget request"
      what="This request"
    >
      {(request) => (
        <>
          <a className={LINK} href={base}>
            Budget requests
          </a>
          <h1 className="text-2xl font-semibold break-words">
            {request.reference}: {request.item}
          </h1>
          <p className="font-semibold">{stateOf(request)}</p>
          <Stuck request={request} />
          {cameBack(request) ? <Earlier request={request} /> : null}
          <dl className="max-w-xl space-y-3">
            {facts(request).map(([label, words]) =>
              words ? (
                <div key={label}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="break-words whitespace-pre-wrap">{words}</dd>
                </div>
              ) : null
            )}
          </dl>
          <OwnSteps api={api} page={page} request={request} />
          <Decide api={api} request={request} />
          <Receive api={api} request={request} />
          {request.status === "draft" ? null : (
            <section aria-labelledby="steps">
              <h2 className="text-lg font-semibold" id="steps">
                Decisions
              </h2>
              <Steps request={request} />
            </section>
          )}
          {cameBack(request) ? null : <Earlier request={request} />}
        </>
      )}
    </ReportFrame>
  );
}
