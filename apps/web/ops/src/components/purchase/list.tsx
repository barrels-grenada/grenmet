import type { PurchasePage } from "@barrelsgd/api-client";
import { purchaseStatusSchema } from "@barrelsgd/api-client";
import { BUTTON, FIELD, LINK } from "@/components/controls";
import { Pager } from "@/components/guarding/pager";
import { pageNumber } from "@/components/maintenance/parts";
import { money, orderQuery } from "@/lib/purchase/inputs";
import { orderNumber, statuses } from "@/lib/purchase/words";
import type { PageProps } from "./shared";
import { PurchaseFrame } from "./shared";

function Rows({
  title,
  data,
  base,
  href,
  page,
  param,
}: {
  title: string;
  data: PurchasePage | null;
  base: string;
  href: string;
  page: number;
  param?: string;
}) {
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">
        {title}
        {data ? ` (${data.count})` : ""}
      </h2>
      {data ? (
        <>
          {data.data.length ? (
            <ul className="divide-y border-y">
              {data.data.map((order) => (
                <li
                  className="grid gap-x-6 gap-y-1 py-3 sm:grid-cols-2"
                  key={order.id}
                >
                  <div className="min-w-0 wrap-anywhere">
                    <a
                      className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2"
                      href={`${base}/${order.id}`}
                    >
                      {order.supplier}
                    </a>
                    <p className="text-muted-foreground text-sm">
                      {orderNumber(order)}
                    </p>
                  </div>
                  <div className="space-y-1 sm:justify-self-end sm:text-right">
                    <p className="font-medium tabular-nums">
                      {order.currency} {money(order.total_minor)}
                    </p>
                    <p>
                      {statuses[order.status]}
                      {order.step === null
                        ? ""
                        : ` · Round ${order.round}, step ${order.step}`}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p>
              {data.count ? "No orders on this page." : "No matching orders."}
            </p>
          )}
          <Pager
            count={data.count}
            href={href}
            page={page}
            param={param}
            words={["Previous page", "Next page"]}
          />
        </>
      ) : (
        <p role="alert">Could not read the orders in this list.</p>
      )}
    </section>
  );
}

export async function PurchaseList({ params, searchParams }: PageProps) {
  const [{ org }, asked] = await Promise.all([params, searchParams]);
  const base = `/${encodeURIComponent(org)}/purchase-orders`;
  const all = orderQuery(asked);
  const filters = {
    status: all?.status ?? "",
    asset_id: all?.asset_id ?? "",
    budget_year: String(all?.budget_year ?? ""),
    requisition_id: all?.requisition_id ?? "",
    mine: all?.mine ? "1" : "",
    waiting_for_me: all?.waiting_for_me ? "1" : "",
  };
  const href = `${base}?${new URLSearchParams(filters)}`;
  const page = all?.page ?? 1;
  const waitingPage = pageNumber(
    typeof asked.waitingPage === "string" ? asked.waitingPage : undefined
  );
  return (
    <PurchaseFrame
      org={org}
      path={base}
      read={async (api) => {
        if (!all)
          return { access: await api.list(), waiting: null, department: null };
        const waiting = api.list({
          ...all,
          page: waitingPage,
          waiting_for_me: true,
        });
        // Either answer can establish access. One failed collection does not empty the other.
        const department = all.waiting_for_me
          ? Promise.resolve(null)
          : api.list(all);
        const [inbox, orders] = await Promise.allSettled([waiting, department]);
        const first = inbox.status === "fulfilled" ? inbox.value : null;
        const second = orders.status === "fulfilled" ? orders.value : null;
        if (!(first || second))
          throw inbox.status === "rejected"
            ? inbox.reason
            : new Error("Could not read orders.");
        return { access: first ?? second, waiting: first, department: second };
      }}
      title="Purchase orders"
    >
      {({ access, waiting, department }) => (
        <>
          <div className="flex flex-wrap gap-2">
            {access?.can_create ? (
              <a className={LINK} href={`${base}/new`}>
                New order
              </a>
            ) : null}
            {access?.can_manage_settings ? (
              <a className={LINK} href={`${base}/settings`}>
                Approval levels
              </a>
            ) : null}
          </div>
          {filters.asset_id || filters.requisition_id ? (
            <ul aria-label="Linked filters" className="flex flex-wrap gap-2">
              {(
                [
                  ["asset_id", "asset"],
                  ["requisition_id", "requisition"],
                ] as const
              ).map(([field, label]) => {
                if (!filters[field]) return null;
                const remaining = new URLSearchParams(filters);
                remaining.delete(field);
                return (
                  <li key={field}>
                    <a className={LINK} href={`${base}?${remaining}`}>
                      Clear linked {label} filter
                    </a>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <form
            action={base}
            autoComplete="off"
            className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-4"
          >
            {filters.asset_id ? (
              <input name="asset_id" type="hidden" value={filters.asset_id} />
            ) : null}
            {filters.requisition_id ? (
              <input
                name="requisition_id"
                type="hidden"
                value={filters.requisition_id}
              />
            ) : null}
            <label>
              Status
              <select
                className={FIELD}
                defaultValue={filters.status}
                name="status"
              >
                <option value="">All states</option>
                {purchaseStatusSchema.options.map((status) => (
                  <option key={status} value={status}>
                    {statuses[status]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Budget year
              <input
                className={FIELD}
                defaultValue={filters.budget_year}
                max={2200}
                min={2000}
                name="budget_year"
                type="number"
              />
            </label>
            <label className="flex min-h-11 items-center gap-2">
              <input
                defaultChecked={Boolean(filters.mine)}
                name="mine"
                type="checkbox"
                value="1"
              />
              Prepared by me
            </label>
            <label className="flex min-h-11 items-center gap-2">
              <input
                defaultChecked={Boolean(filters.waiting_for_me)}
                name="waiting_for_me"
                type="checkbox"
                value="1"
              />
              Only waiting for me
            </label>
            <div className="flex flex-wrap gap-2">
              <button className={BUTTON} type="submit">
                Apply filters
              </button>
              <a className={LINK} href={base}>
                Clear
              </a>
            </div>
          </form>
          {all ? (
            <>
              <Rows
                base={base}
                data={waiting}
                href={`${href}&page=${page}`}
                page={waitingPage}
                param="waitingPage"
                title="Waiting for me"
              />
              {all.waiting_for_me ? null : (
                <Rows
                  base={base}
                  data={department}
                  href={`${href}&waitingPage=${waitingPage}`}
                  page={page}
                  title="Department orders"
                />
              )}
            </>
          ) : (
            <p role="alert">Check the filters and try again.</p>
          )}
        </>
      )}
    </PurchaseFrame>
  );
}
