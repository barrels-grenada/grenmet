import type {
  WorkOrderAssetPublic,
  WorkOrderSchedulePublic,
} from "@barrelsgd/api-client";
import { Pager } from "@/components/guarding/pager";
import { BUTTON, FIELD, LINK } from "@/components/report-frame";
import type { WorkReader } from "@/lib/maintenance/data";
import { allSchedules } from "@/lib/maintenance/data";
import { scheduleKeys } from "@/lib/maintenance/pages";
import { STATUS_WORDS } from "@/lib/work/words";
import type { PageProps, RecordProps } from "./parts";
import {
  assetState,
  MaintenanceFrame,
  pageNumber,
  SaveForm,
  ScheduleDates,
  scheduleState,
  TextField,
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
            <label>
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
              <li className="min-w-0 py-3 wrap-anywhere" key={asset.id}>
                <a
                  className={`${LINK} max-w-full wrap-anywhere`}
                  href={`${base}/${encodeURIComponent(asset.id)}`}
                >
                  {asset.name}
                </a>
                <p className="mt-1">
                  {asset.code} · {asset.place} · {assetState(asset.in_service)}
                </p>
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
  const page = pageNumber((await searchParams).page);
  const root = `/${encodeURIComponent(org)}`;
  const path = `${root}/assets/${encodeURIComponent(id)}`;
  return (
    <MaintenanceFrame
      keys={["assets.read"]}
      org={org}
      path={path}
      read={async (api, has) => {
        const asset = await api.asset(id);
        const [orders, schedules] = await Promise.all([
          has("orders.read")
            ? api.orders(asset.id, page).catch(() => null)
            : undefined,
          has("schedules.read")
            ? allSchedules(api)
                .then((rows) => rows.filter((row) => row.asset_id === asset.id))
                .catch(() => null)
            : undefined,
        ]);
        return {
          asset,
          orders,
          schedules,
          edit: has("assets.update"),
          add: scheduleKeys.every(has),
          changeSchedule: has("schedules.update"),
        };
      }}
      title="Asset"
    >
      {({ asset, orders, schedules, edit, add, changeSchedule }) => (
        <>
          <section className="space-y-2 wrap-anywhere">
            <h2 className="text-xl font-semibold">{asset.name}</h2>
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
          <AssetOrders orders={orders} page={page} path={path} root={root} />
          <AssetSchedules
            asset={asset}
            edit={changeSchedule}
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
                <span>{STATUS_WORDS[order.status]}</span>
              </li>
            ))}
          </ul>
          <Pager count={orders.count} href={`${path}?`} page={page} />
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
}: {
  schedules: WorkOrderSchedulePublic[] | null | undefined;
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
          {schedules.length === 0 ? <p>No maintenance schedules.</p> : null}
          <ul className="divide-y">
            {schedules.map((schedule) => (
              <li className="space-y-1 py-3" key={schedule.id}>
                <ScheduleDates schedule={schedule} />
                <p>{scheduleState(schedule, asset.in_service)}</p>
                {edit ? (
                  <a
                    className={LINK}
                    href={`${root}/schedules/${encodeURIComponent(schedule.id)}/edit`}
                  >
                    Change schedule{" "}
                    <span className="sr-only">due {schedule.next_due}</span>
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function AssetForm({
  org,
  asset,
}: {
  org: string;
  asset?: WorkOrderAssetPublic;
}) {
  const root = `/${encodeURIComponent(org)}`;
  const base = `${root}/assets`;
  const path = asset ? `${base}/${encodeURIComponent(asset.id)}` : base;
  return (
    <SaveForm
      action={`/api/org${root}/maintenance/assets/${asset ? encodeURIComponent(asset.id) : "new"}`}
      back={path}
      label={asset ? "Save asset" : "Add asset"}
    >
      <TextField label="Name" maxLength={200} name="name" value={asset?.name} />
      {asset ? (
        <p>
          Code <strong>{asset.code}</strong>
        </p>
      ) : (
        <label className="block">
          Code
          <input
            className={FIELD}
            maxLength={24}
            name="code"
            pattern={"[A-Za-z0-9][A-Za-z0-9_\\-]*"}
            required
          />
          <span className="text-muted-foreground">
            Up to 24 letters, digits, hyphens or underscores. Start with a
            letter or digit.
          </span>
        </label>
      )}
      <TextField label="Kind" maxLength={100} name="kind" value={asset?.kind} />
      <TextField
        label="Place"
        maxLength={200}
        name="place"
        value={asset?.place}
      />
      <label className="block">
        Note
        <textarea
          className={FIELD}
          defaultValue={asset?.note ?? ""}
          maxLength={2000}
          name="note"
          rows={3}
        />
      </label>
      {asset ? (
        <label className="block">
          State
          <select className={FIELD} defaultValue="keep" name="in_service">
            <option value="keep">Keep current state</option>
            <option value="yes">In service</option>
            <option value="no">Retired</option>
          </select>
          <span className="text-muted-foreground">
            {assetState(asset.in_service)} when this page was opened. Retiring
            stops new work and scheduled orders. Its history stays available.
          </span>
        </label>
      ) : null}
    </SaveForm>
  );
}

export async function NewAsset({ params }: PageProps) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}/assets`;
  return (
    <MaintenanceFrame
      keys={["assets.read", "assets.create"]}
      org={org}
      path={`${base}/new`}
      read={async () => null}
      title="Add asset"
    >
      {() => <AssetForm org={org} />}
    </MaintenanceFrame>
  );
}

export async function EditAsset({ params }: RecordProps) {
  const { org, id } = await params;
  const base = `/${encodeURIComponent(org)}/assets`;
  return (
    <MaintenanceFrame
      keys={["assets.read", "assets.update"]}
      org={org}
      path={`${base}/${encodeURIComponent(id)}/edit`}
      read={(api) => api.asset(id)}
      title="Change asset"
    >
      {(asset) => <AssetForm asset={asset} org={org} />}
    </MaintenanceFrame>
  );
}
