import type { Metadata } from "next";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import type { Show } from "@/lib/budget/data";
import { loadBudget } from "@/lib/budget/data";
import { money, stateOf } from "@/lib/budget/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Budget requests" };

const SHOW: Record<Show, string> = {
  waiting: "Waiting for you",
  mine: "Your own requests",
  approved: "Approved, for the accounts office",
  all: "All you may read",
};
const EMPTY: Record<Show, string> = {
  waiting: "Nothing waits for you.",
  mine: "You have not asked for anything yet.",
  approved: "Nothing waits for the accounts office.",
  all: "There are no requests you may read.",
};

export default async function BudgetPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ show?: string | string[] }>;
}) {
  const { org } = await params;
  const { show: asked } = await searchParams;
  const chosen =
    typeof asked === "string" && Object.hasOwn(SHOW, asked)
      ? (asked as Show)
      : undefined;
  const base = `/${encodeURIComponent(org)}/budget`;
  return (
    <ReportFrame
      load={(token) => loadBudget(token, org, chosen)}
      org={org}
      part="Stores"
      path={`/${org}/budget`}
      title="budget requests"
      what="The budget requests"
    >
      {({ access, decides, page, show }) => (
        <>
          <h1 className="text-2xl font-semibold">Budget requests</h1>
          {access.can_write_budget_requests ? (
            <a className={BUTTON} href={`${base}/new`}>
              Ask for something
            </a>
          ) : null}
          <form
            action={base}
            className="flex max-w-xl flex-wrap items-end gap-3"
          >
            <label className="block">
              Show
              <select className={FIELD} defaultValue={show} name="show">
                {Object.entries(SHOW)
                  .filter(
                    ([key]) =>
                      (key !== "waiting" || decides) &&
                      (key !== "approved" || access.can_receive_budget_requests)
                  )
                  .map(([key, words]) => (
                    <option key={key} value={key}>
                      {words}
                    </option>
                  ))}
              </select>
            </label>
            <button className={LINK} type="submit">
              Show
            </button>
          </form>
          <section aria-labelledby="list" className="space-y-4">
            <h2 className="text-lg font-semibold" id="list">
              {SHOW[show]}
            </h2>
            {page.data.length === 0 ? <p>{EMPTY[show]}</p> : null}
            {page.count > page.data.length ? (
              <p>
                The newest {page.data.length} of {page.count}.
              </p>
            ) : null}
            <ul className="divide-y">
              {page.data.map((request) => (
                <li className="space-y-1 py-4" key={request.id}>
                  <a
                    className="inline-flex min-h-12 items-center text-lg font-semibold break-words underline underline-offset-2"
                    href={`${base}/${encodeURIComponent(request.id)}`}
                  >
                    {request.reference}: {request.item}
                  </a>
                  <p className="break-words">
                    {money(request.requested_amount_minor, request.currency)},{" "}
                    {request.requester_name}, {request.department_name}
                  </p>
                  <p>{stateOf(request)}</p>
                  {request.nobody_can_sign ? (
                    <p className="font-semibold">
                      Nobody can take the next step now.
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </ReportFrame>
  );
}
