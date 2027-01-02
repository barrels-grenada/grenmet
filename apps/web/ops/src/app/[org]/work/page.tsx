import type { WorkOrderPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { LINK, ReportFrame } from "@/components/report-frame";
import { OrderLine } from "@/components/work/order-line";
import { StepForm } from "@/components/work/step-form";
import type { WorkMe } from "@/lib/work/data";
import { loadAllWork, loadMyWork, ORDERS_ON_PAGE } from "@/lib/work/data";
import { placeWords } from "@/lib/work/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Work orders" };

interface Page {
  count: number;
  data: WorkOrderPublic[];
}

function MaintenanceLinks({ base, me }: { base: string; me: WorkMe }) {
  return (
    <div className="flex flex-wrap gap-2">
      {me.assets ? (
        <a className={LINK} href={`${base}/assets`}>
          Assets
        </a>
      ) : null}
      {me.schedules ? (
        <a className={LINK} href={`${base}/schedules`}>
          Maintenance schedules
        </a>
      ) : null}
    </div>
  );
}

function QuickStep({
  me,
  order,
  org,
}: {
  me: WorkMe;
  order: WorkOrderPublic;
  org: string;
}) {
  if (order.status === "open" && me.start) {
    return <StepForm order={order} org={org} step="take" words="Take it" />;
  }
  return order.status === "assigned" &&
    order.assigned_to === me.id &&
    me.start ? (
    <StepForm order={order} org={org} step="start" words="Start" />
  ) : null;
}

function Orders({
  me,
  orders,
  org,
}: {
  me: WorkMe;
  orders: WorkOrderPublic[];
  org: string;
}) {
  const now = Date.now();
  return (
    <ul className="divide-y">
      {orders.map((order) => (
        <li
          className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4"
          key={order.id}
        >
          <div className="min-w-0 space-y-1">
            <OrderLine me={me.id} now={now} order={order} />
            <p className="text-lg font-semibold break-words">{order.title}</p>
            <p className="text-muted-foreground break-words">
              {order.number}, {placeWords(order.place)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <QuickStep me={me} order={order} org={org} />
            <a
              className={LINK}
              href={`/${encodeURIComponent(org)}/work/${encodeURIComponent(order.id)}`}
            >
              Open <span className="sr-only">{order.number}</span>
            </a>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Group({
  empty,
  me,
  org,
  page,
  rest = "All under way",
  title,
}: {
  empty: string;
  me: WorkMe;
  org: string;
  page: Page;
  /** The view that shows the ones left out here. */
  rest?: string;
  title: string;
}) {
  return (
    <section aria-label={title}>
      <h2 className="text-lg font-semibold">
        {title} ({page.count})
      </h2>
      {page.count === 0 ? <p>{empty}</p> : null}
      <Orders me={me} orders={page.data} org={org} />
      {page.count > page.data.length ? (
        <p>
          The first {page.data.length} are shown. The rest is under "{rest}".
        </p>
      ) : null}
    </section>
  );
}

const VIEWS = [
  { show: undefined, words: "Yours and free" },
  { show: "all", words: "All under way" },
  { show: "over", words: "Finished and cancelled" },
] as const;
type Show = (typeof VIEWS)[number]["show"];

function Views({ base, show }: { base: string; show: Show }) {
  return (
    <nav aria-label="Which work orders" className="flex flex-wrap gap-2">
      {VIEWS.map((view) => (
        <a
          aria-current={view.show === show ? "page" : undefined}
          className={`${LINK} aria-[current=page]:border-primary aria-[current=page]:font-semibold`}
          href={view.show ? `${base}?show=${view.show}` : base}
          key={view.words}
        >
          {view.words}
        </a>
      ))}
    </nav>
  );
}

function Turn({
  base,
  count,
  page,
  show,
}: {
  base: string;
  count: number;
  page: number;
  show: Show;
}) {
  const last = Math.max(1, Math.ceil(count / ORDERS_ON_PAGE));
  const to = (n: number) => `${base}?show=${show}&page=${n}`;
  if (page > last) {
    return (
      <a className={LINK} href={to(last)}>
        Last page
      </a>
    );
  }
  return last === 1 ? null : (
    <nav aria-label="Pages" className="flex flex-wrap items-center gap-3">
      {page > 1 ? (
        <a className={LINK} href={to(page - 1)}>
          Page before
        </a>
      ) : null}
      <span>
        Page {page} of {last}
      </span>
      {page < last ? (
        <a className={LINK} href={to(page + 1)}>
          Next page
        </a>
      ) : null}
    </nav>
  );
}

const PAGE = /^[1-9]\d{0,3}$/u;

export default async function WorkOrdersPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ page?: string; show?: string }>;
}) {
  const { org } = await params;
  const asked = await searchParams;
  const show = VIEWS.find((view) => view.show === asked.show)?.show;
  const page = PAGE.test(asked.page ?? "") ? Number(asked.page) : 1;
  const base = `/${encodeURIComponent(org)}/work`;
  const frame = {
    org,
    part: "Work orders",
    path: `/${org}/work`,
    title: "work orders",
    what: "The work orders",
  };
  const top = (
    <>
      <h1 className="text-2xl font-semibold">Work orders</h1>
      <Views base={base} show={show} />
    </>
  );
  if (show === undefined) {
    return (
      <ReportFrame {...frame} load={(token) => loadMyWork(token, org)}>
        {({ finished, free, me, mine }) => (
          <>
            {top}
            <MaintenanceLinks base={`/${encodeURIComponent(org)}`} me={me} />
            <Group
              empty="You have no work orders now."
              me={me}
              org={org}
              page={mine}
              title="Yours"
            />
            <Group
              empty="Every work order has somebody."
              me={me}
              org={org}
              page={free}
              title="Nobody has these yet"
            />
            {finished ? (
              <Group
                empty="No finished work waits for a check."
                me={me}
                org={org}
                page={finished}
                rest="Finished and cancelled"
                title="Finished, to be checked"
              />
            ) : null}
          </>
        )}
      </ReportFrame>
    );
  }
  return (
    <ReportFrame
      {...frame}
      load={(token) => loadAllWork(token, org, { over: show === "over", page })}
    >
      {({ me, orders }) => (
        <>
          {top}
          <MaintenanceLinks base={`/${encodeURIComponent(org)}`} me={me} />
          {orders.count === 0 ? <p>There are none.</p> : null}
          <Orders me={me} orders={orders.data} org={org} />
          <Turn base={base} count={orders.count} page={page} show={show} />
        </>
      )}
    </ReportFrame>
  );
}
