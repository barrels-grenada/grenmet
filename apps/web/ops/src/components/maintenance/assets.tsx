import type { WorkOrderAssetPublic } from "@barrelsgd/api-client";
import { Pager } from "@/components/guarding/pager";
import { BUTTON, FIELD, LINK } from "@/components/report-frame";
import type { WorkReader } from "@/lib/maintenance/data";
import {
  SCHEDULE_END,
  SCHEDULE_UPDATE,
  scheduleKeys,
} from "@/lib/maintenance/pages";
import { hasScheduleState } from "@/lib/maintenance/schedule-state";
import { shortDay } from "@/lib/report-format";
import { isLate, STATUS_WORDS } from "@/lib/work/words";
import type { PageProps, RecordProps } from "./parts";
import {
  assetState,
  MaintenanceFrame,
  pageNumber,
  ScheduleDates,
  ScheduleOrderNote,
  scheduleState,
} from "./parts";

export async function Assets({ params, searchParams }: PageProps) {
  const { org } = await params;
  const asked = await searchParams;
  const q =
    typeof asked.q === "string"
      ? [...asked.q.trim()].slice(0, 200).join("")
      : "";
  const page = pageNumber(asked.page);
  const base = `/${encodeURIComponent(org)}/assets`;
  const href = `${base}?q=${encodeURIComponent(q)}`;
  return (
    <MaintenanceFrame
      keys={["assets.read"]}
      org={org}
      path={`${href}&page=${page}`}
      read={async (api, has) => ({
        list: await api.assets(page, undefined, q || undefined),
        add: has("assets.create"),
      })}
      title="Assets"
    >
      {({ list, add }) => (
        <>
          {add ? (
            <div>
              <a className={LINK} href={`${base}/new`}>
                Add asset
              </a>
            </div>
          ) : null}
          <form
            action={base}
            autoComplete="off"
            className="flex flex-wrap items-end gap-2"
          >
            <label className="block min-w-0 grow sm:max-w-sm">
              Search name, code or place
              <input
                className={FIELD}
                defaultValue={q}
                maxLength={200}
                name="q"
                type="search"
              />
            </label>
            <button className={BUTTON} type="submit">
              Search
            </button>
            {q ? (
              <a className={LINK} href={base}>
                Clear search
              </a>
            ) : null}
          </form>
          {list.data.length === 0 ? (
            <p>
              {page > 1
                ? "There are no assets on this page."
                : "No matching assets."}
            </p>
          ) : null}
          <ul className="divide-y">
            {list.data.map((asset) => (
              <li
                className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4"
                key={asset.id}
              >
                <div className="min-w-0 space-y-1 wrap-anywhere">
                  <a
                    className="inline-flex min-h-11 items-center text-lg font-semibold underline underline-offset-2"
                    href={`${base}/${encodeURIComponent(asset.id)}`}
                  >
                    {asset.name}
                  </a>
                  <p className="text-muted-foreground">
                    {asset.code} · {asset.place}
                  </p>
                  <p>{assetState(asset.in_service)}</p>
                </div>
              </li>
            ))}
          </ul>
          <Pager count={list.count} href={href} page={page} />
        </>
      )}
    </MaintenanceFrame>
  );
}

export async function AssetDetail({ params, searchParams }: RecordProps) {
  const { org, id } = await params;
  const asked = await searchParams;
  const page = pageNumber(asked.page);
  const schedulePage = pageNumber(asked.schedulePage);
  const root = `/${encodeURIComponent(org)}`;
  const path = `${root}/assets/${encodeURIComponent(id)}`;
  return (
    <MaintenanceFrame
      keys={["assets.read"]}
      org={org}
      path={`${path}?page=${page}&schedulePage=${schedulePage}`}
      read={async (api, has) => {
        const asset = await api.asset(id);
        const [orders, schedules] = await Promise.all([
          has("orders.read")
            ? api.orders(asset.id, page).catch(() => null)
            : undefined,
          has("schedules.read")
            ? api
                .schedules(schedulePage, { asset_id: asset.id })
                .catch(() => null)
            : undefined,
        ]);
        return {
          asset,
          orders,
          schedules,
          edit: has("assets.update"),
          add: scheduleKeys.every(has),
          changeSchedule: has(SCHEDULE_UPDATE) || has(SCHEDULE_END),
        };
      }}
      showHeading={false}
      title="Asset"
    >
      {({ asset, orders, schedules, edit, add, changeSchedule }) => (
        <>
          <section className="space-y-2 wrap-anywhere">
            <h1 className="text-2xl font-semibold">{asset.name}</h1>
            <p>
              {asset.code} · {asset.kind} · {assetState(asset.in_service)}
            </p>
            <p>{asset.place}</p>
            {asset.note ? (
              <p className="whitespace-pre-wrap">{asset.note}</p>
            ) : null}
          </section>
          <div className="flex flex-wrap gap-2">
            <a className={LINK} href={`${root}/assets`}>
              All assets
            </a>
            {edit ? (
              <a className={LINK} href={`${path}/edit`}>
                Change asset
              </a>
            ) : null}
            {asset.in_service && add ? (
              <a
                className={LINK}
                href={`${root}/schedules/new?asset=${encodeURIComponent(asset.id)}`}
              >
                Add schedule
              </a>
            ) : null}
          </div>
          <AssetOrders
            orders={orders}
            page={page}
            path={`${path}?schedulePage=${schedulePage}`}
            root={root}
          />
          {orders === undefined && schedules?.data.length ? (
            <p>You do not have access to work orders.</p>
          ) : null}
          <AssetSchedules
            asset={asset}
            edit={changeSchedule}
            href={`${path}?page=${page}`}
            page={schedulePage}
            root={root}
            schedules={schedules}
          />
        </>
      )}
    </MaintenanceFrame>
  );
}

function AssetOrders({
  orders,
  page,
  path,
  root,
}: {
  orders: Awaited<ReturnType<WorkReader["orders"]>> | null | undefined;
  page: number;
  path: string;
  root: string;
}) {
  if (orders === undefined) return null;
  const now = Date.now();
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">Work orders</h2>
      {orders === null ? (
        <p role="status">Could not read the work orders.</p>
      ) : (
        <>
          {orders.data.length === 0 ? (
            <p>No work orders on this page.</p>
          ) : null}
          <ul className="divide-y">
            {orders.data.map((order) => (
              <li className="py-2 wrap-anywhere" key={order.id}>
                <a
                  className={`${LINK} max-w-full wrap-anywhere`}
                  href={`${root}/work/${encodeURIComponent(order.id)}`}
                >
                  {order.number} {order.title}
                </a>{" "}
                <span>{STATUS_WORDS[order.status]}</span>{" "}
                {isLate(order, now) ? <strong>Late</strong> : null}
              </li>
            ))}
          </ul>
          <Pager count={orders.count} href={path} page={page} />
        </>
      )}
    </section>
  );
}

function AssetSchedules({
  schedules,
  asset,
  root,
  edit,
  href,
  page,
}: {
  schedules: Awaited<ReturnType<WorkReader["schedules"]>> | null | undefined;
  href: string;
  page: number;
  asset: WorkOrderAssetPublic;
  root: string;
  edit: boolean;
}) {
  if (schedules === undefined) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">Maintenance schedules</h2>
      {schedules === null ? (
        <p role="status">Could not read the maintenance schedules.</p>
      ) : (
        <>
          {schedules.data.length > 0 ? <ScheduleOrderNote /> : null}
          {schedules.data.length === 0 ? (
            <p>
              {page > 1
                ? "No maintenance schedules on this page."
                : "No maintenance schedules."}
            </p>
          ) : null}
          <ul className="divide-y">
            {schedules.data.map((schedule) => (
              <li className="space-y-1 py-3" key={schedule.id}>
                <ScheduleDates schedule={schedule} />
                <p>{scheduleState(schedule, asset.in_service)}</p>
                {edit ? (
                  <a
                    className={LINK}
                    href={`${root}/schedules/${encodeURIComponent(schedule.id)}/edit`}
                  >
                    {!hasScheduleState(schedule) || schedule.ended
                      ? "View schedule"
                      : "Open schedule"}{" "}
                    <span className="sr-only">
                      due {shortDay(schedule.next_due)}
                    </span>
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
          <Pager
            count={schedules.count}
            href={href}
            page={page}
            param="schedulePage"
            words={["Previous schedules", "Next schedules"]}
          />
        </>
      )}
    </section>
  );
}
