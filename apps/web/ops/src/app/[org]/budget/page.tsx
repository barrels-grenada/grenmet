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

const PAGE_NUMBER = /^[1-9]\d{0,3}$/u;

type List = NonNullable<
  Extract<
    Awaited<ReturnType<typeof loadBudget>>,
    { kind: "ok" }
  >["data"]["list"]
>;

function Choose({ base, list }: Readonly<{ base: string; list: List }>) {
  return (
    <form
      action={base}
      autoComplete="off"
      className="flex max-w-xl flex-wrap items-end gap-3"
    >
      <label className="block">
        Show
        <select className={FIELD} defaultValue={list.show} name="show">
          {(Object.keys(list.offered) as Show[]).map((one) => (
            <option key={one} value={one}>
              {SHOW[one]}
              {list.offered[one] ? ` (${list.offered[one]})` : ""}
            </option>
          ))}
        </select>
      </label>
      <button className={LINK} type="submit">
        Show
      </button>
    </form>
  );
}

function Requests({
  base,
  list: { page, show },
}: Readonly<{ base: string; list: List }>) {
  const to = (number: number) => `${base}?show=${show}&page=${number}`;
  const lastPage = Math.max(1, Math.ceil(page.count / page.size));
  return (
    <section aria-labelledby="list" className="space-y-4">
      <h2 className="text-lg font-semibold" id="list">
        {SHOW[show]}
      </h2>
      {page.count === 0 ? <p>{EMPTY[show]}</p> : null}
      {page.page > lastPage ? (
        <p>
          <a className={LINK} href={to(lastPage)}>
            Go to the last page
          </a>
        </p>
      ) : null}
      <ul className="divide-y">
        {page.data.map((request) => (
          <li className="space-y-1 py-4" key={request.id}>
            <a
              className="inline-flex min-h-12 max-w-full min-w-0 items-center text-lg font-semibold underline underline-offset-2"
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
      {lastPage > 1 && page.page <= lastPage ? (
        <nav aria-label="Pages" className="flex flex-wrap items-center gap-3">
          {page.page > 1 ? (
            <a className={LINK} href={to(page.page - 1)}>
              Newer
            </a>
          ) : null}
          <span>
            Page {page.page} of {lastPage}
          </span>
          {page.page * page.size < page.count ? (
            <a className={LINK} href={to(page.page + 1)}>
              Older
            </a>
          ) : null}
        </nav>
      ) : null}
    </section>
  );
}

export default async function BudgetPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{
    page?: string | string[];
    show?: string | string[];
  }>;
}) {
  const { org } = await params;
  const { page: number, show: asked } = await searchParams;
  const chosen =
    typeof asked === "string" && Object.hasOwn(SHOW, asked)
      ? (asked as Show)
      : undefined;
  const page = PAGE_NUMBER.test(String(number)) ? Number(number) : 1;
  const base = `/${encodeURIComponent(org)}/budget`;
  return (
    <ReportFrame
      load={(token) => loadBudget(token, org, chosen, page)}
      org={org}
      part="Stores"
      path={`/${org}/budget`}
      title="budget requests"
      what="The budget requests"
    >
      {({ access, list }) => (
        <>
          <h1 className="text-2xl font-semibold">Budget requests</h1>
          <div className="flex flex-wrap gap-3">
            {access.can_write_budget_requests ? (
              <a className={BUTTON} href={`${base}/new`}>
                Ask for something
              </a>
            ) : null}
            {access.can_manage_budget_deputy ? (
              <a className={LINK} href={`${base}/deputy`}>
                The deputy
              </a>
            ) : null}
          </div>
          {list ? (
            <>
              <Choose base={base} list={list} />
              <Requests base={base} list={list} />
            </>
          ) : (
            <p>Reading requests is not part of your role.</p>
          )}
        </>
      )}
    </ReportFrame>
  );
}
