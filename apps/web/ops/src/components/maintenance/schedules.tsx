import { Pager } from "@/components/guarding/pager";
import { FIELD, LINK } from "@/components/report-frame";
import {
  SCHEDULE_END,
  SCHEDULE_UPDATE,
  scheduleKeys,
} from "@/lib/maintenance/pages";
import { hasScheduleState } from "@/lib/maintenance/schedule-state";
import { shortDay } from "@/lib/report-format";
import type { PageProps } from "./parts";
import {
  MaintenanceFrame,
  pageNumber,
  ScheduleDates,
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
        return {
          list,
          templates,
          assets,
          add: scheduleKeys.every(has),
          manage: has(SCHEDULE_UPDATE) || has(SCHEDULE_END),
        };
      }}
      title="Maintenance schedules"
    >
      {({ list, templates, assets, add, manage }) => (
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
              const asset = assets?.data.find(
                (item) => item.id === schedule.asset_id
              );
              const title =
                template?.title ?? schedule.place ?? "Maintenance schedule";
              return (
                <li
                  className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4"
                  key={schedule.id}
                >
                  <div className="min-w-0 space-y-1 wrap-anywhere">
                    <h2 className="text-lg font-semibold">{title}</h2>
                    <p className="text-muted-foreground">
                      {asset?.name ??
                        (schedule.asset_id
                          ? "Asset name unavailable"
                          : "No asset")}
                    </p>
                    {schedule.place && schedule.place !== title ? (
                      <p>{schedule.place}</p>
                    ) : null}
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
