import type { WorkOrderAssetPublic } from "@barrelsgd/api-client";
import { Pager } from "@/components/guarding/pager";
import { FIELD, LINK } from "@/components/report-frame";
import {
  SCHEDULE_END,
  SCHEDULE_UPDATE,
  scheduleAssetName,
  scheduleKeys,
  TEMPLATE_UNAVAILABLE,
} from "@/lib/maintenance/pages";
import { hasScheduleState } from "@/lib/maintenance/schedule-state";
import { shortDay } from "@/lib/report-format";
import type { PageProps } from "./parts";
import {
  MaintenanceFrame,
  pageNumber,
  ScheduleDates,
  ScheduleOrderNote,
  scheduleState,
} from "./parts";

export async function Schedules({ params, searchParams }: PageProps) {
  const [{ org }, asked] = await Promise.all([params, searchParams]);
  const root = `/${encodeURIComponent(org)}`;
  const base = `${root}/schedules`;
  const page = pageNumber(asked.page);
  const show =
    asked.show === "active" || asked.show === "paused" ? asked.show : "all";
  const href = `${base}?show=${show}`;
  return (
    <MaintenanceFrame
      keys={["schedules.read"]}
      org={org}
      path={`${href}&page=${page}`}
      read={async (api, has) => {
        const [list, templates, assets] = await Promise.all([
          api.schedules(
            page,
            show === "all" ? {} : { active: show === "active" }
          ),
          has("templates.read") ? api.templates().catch(() => null) : undefined,
          has("assets.read")
            ? api.assets(1, 1000).catch(() => null)
            : undefined,
        ]);
        const linked = new Map(assets?.data.map((asset) => [asset.id, asset]));
        if (assets) {
          const missing = new Set(
            list.data.flatMap(({ asset_id }) =>
              asset_id && !linked.has(asset_id) ? [asset_id] : []
            )
          );
          await Promise.all(
            [...missing].map(async (id) => {
              const asset = await api.asset(id).catch(() => null);
              if (asset) linked.set(id, asset);
            })
          );
        }
        return {
          list,
          templates,
          assets,
          linked,
          add: scheduleKeys.every(has),
          manage: has(SCHEDULE_UPDATE) || has(SCHEDULE_END),
        };
      }}
      title="Maintenance schedules"
    >
      {({ list, templates, assets, linked, add, manage }) => (
        <>
          <form
            action={base}
            autoComplete="off"
            className="flex flex-wrap items-end gap-3"
          >
            <label>
              Show
              <select className={FIELD} defaultValue={show} name="show">
                <option value="all">All</option>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
              </select>
            </label>
            <button className={LINK} type="submit">
              Apply filter
            </button>
            {add ? (
              <a className={LINK} href={`${base}/new`}>
                Add schedule
              </a>
            ) : null}
          </form>
          <p>Dates are in Grenada time.</p>
          {list.data.length > 0 ? <ScheduleOrderNote /> : null}
          {templates === null ? (
            <p role="status">Could not read template names.</p>
          ) : null}
          {assets === null ? (
            <p role="status">Could not read asset names or states.</p>
          ) : null}
          {list.data.length === 0 ? (
            <p>No matching schedules on this page.</p>
          ) : null}
          <ul className="divide-y">
            {list.data.map((schedule) => {
              const template = templates?.data.find(
                (item) => item.id === schedule.template_id
              );
              const asset: WorkOrderAssetPublic | undefined = schedule.asset_id
                ? linked.get(schedule.asset_id)
                : undefined;
              const title = template?.title ?? TEMPLATE_UNAVAILABLE;
              return (
                <li
                  className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4"
                  key={schedule.id}
                >
                  <div className="min-w-0 space-y-1 wrap-anywhere">
                    <h2 className="text-lg font-semibold">{title}</h2>
                    <p className="text-muted-foreground">
                      {scheduleAssetName(schedule.asset_id, asset)}
                    </p>
                    {schedule.place ? <p>{schedule.place}</p> : null}
                    <ScheduleDates schedule={schedule} />
                    <p>{scheduleState(schedule, asset?.in_service)}</p>
                  </div>
                  {manage ? (
                    <a
                      className={LINK}
                      href={`${base}/${encodeURIComponent(schedule.id)}/edit`}
                    >
                      {!hasScheduleState(schedule) || schedule.ended
                        ? "View schedule"
                        : "Open schedule"}{" "}
                      <span className="sr-only">
                        {title}, due {shortDay(schedule.next_due)}
                      </span>
                    </a>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <Pager
            count={list.count}
            href={href}
            page={page}
            words={["Previous page", "Next page"]}
          />
        </>
      )}
    </MaintenanceFrame>
  );
}
