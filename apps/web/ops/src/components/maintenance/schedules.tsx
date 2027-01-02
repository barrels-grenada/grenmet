import { Pager } from "@/components/guarding/pager";
import { FIELD, LINK } from "@/components/report-frame";
import { OpsApiError, safeId } from "@/lib/api";
import { grenadaToday } from "@/lib/log-day";
import { allAssets, allSchedules } from "@/lib/maintenance/data";
import { scheduleKeys, templateKeys } from "@/lib/maintenance/pages";
import type { PageProps, RecordProps } from "./parts";
import {
  MaintenanceFrame,
  pageNumber,
  SaveForm,
  ScheduleDates,
  scheduleState,
  TextField,
} from "./parts";

export async function Schedules({ params, searchParams }: PageProps) {
  const { org } = await params;
  const root = `/${encodeURIComponent(org)}`;
  const base = `${root}/schedules`;
  const page = pageNumber((await searchParams).page);
  return (
    <MaintenanceFrame
      keys={["schedules.read"]}
      org={org}
      path={`${base}?page=${page}`}
      read={async (api, has) => {
        const [list, templates, assets] = await Promise.all([
          api.schedules(page),
          has("templates.read") ? api.templates().catch(() => null) : undefined,
          has("assets.read") ? allAssets(api).catch(() => null) : undefined,
        ]);
        return {
          list,
          templates,
          assets,
          add: scheduleKeys.every(has),
          edit: has("schedules.update"),
        };
      }}
      title="Maintenance schedules"
    >
      {({ list, templates, assets, add, edit }) => (
        <>
          {add ? (
            <div>
              <a className={LINK} href={`${base}/new`}>
                Add schedule
              </a>
            </div>
          ) : null}
          <p>Dates are in Grenada time.</p>
          {templates === null ? (
            <p role="status">Could not read template names.</p>
          ) : null}
          {assets === null ? (
            <p role="status">Could not read asset names or states.</p>
          ) : null}
          {list.data.length === 0 ? (
            <p>
              {page > 1
                ? "There are no schedules on this page."
                : "No maintenance schedules."}
            </p>
          ) : null}
          <ul className="divide-y">
            {list.data.map((schedule) => {
              const template = templates?.find(
                (item) => item.id === schedule.template_id
              );
              const asset = assets?.find(
                (item) => item.id === schedule.asset_id
              );
              return (
                <li className="space-y-1 py-3 wrap-anywhere" key={schedule.id}>
                  {template ? (
                    <h2 className="font-semibold">{template.title}</h2>
                  ) : null}
                  <p>
                    {asset ? (
                      <a
                        className={LINK}
                        href={`${root}/assets/${encodeURIComponent(asset.id)}`}
                      >
                        {asset.name}
                      </a>
                    ) : (
                      (schedule.place ?? "Place unavailable")
                    )}
                  </p>
                  <ScheduleDates schedule={schedule} />
                  <p>{scheduleState(schedule, asset?.in_service)}</p>
                  {edit ? (
                    <a
                      className={LINK}
                      href={`${base}/${encodeURIComponent(schedule.id)}/edit`}
                    >
                      Change schedule{" "}
                      <span className="sr-only">
                        {template?.title} due {schedule.next_due}
                      </span>
                    </a>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <Pager count={list.count} href={`${base}?`} page={page} />
        </>
      )}
    </MaintenanceFrame>
  );
}

export async function NewSchedule({ params, searchParams }: PageProps) {
  const { org } = await params;
  const { asset } = await searchParams;
  const root = `/${encodeURIComponent(org)}`;
  const base = `${root}/schedules`;
  return (
    <MaintenanceFrame
      keys={scheduleKeys}
      org={org}
      path={`${base}/new`}
      read={async (api, has) => {
        const [assets, templates] = await Promise.all([
          allAssets(api),
          api.templates(),
        ]);
        const active = assets.filter((item) => item.in_service);
        return {
          active,
          templates,
          addAsset: has("assets.create"),
          addTemplate: has("templates.create"),
        };
      }}
      title="Add schedule"
    >
      {({ active, templates, addAsset, addTemplate }) => (
        <>
          {active.length === 0 ? (
            <p>Add an in-service asset before setting a schedule.</p>
          ) : null}
          {active.length === 0 && addAsset ? (
            <div>
              <a className={LINK} href={`${root}/assets/new`}>
                Add asset
              </a>
            </div>
          ) : null}
          {templates.length === 0 ? (
            <p>A work template is required to set a schedule.</p>
          ) : null}
          {addTemplate ? (
            <div>
              <a className={LINK} href={`${root}/templates/new`}>
                Add template
              </a>
            </div>
          ) : null}
          {active.length && templates.length ? (
            <SaveForm
              action={`/api/org${root}/maintenance/schedules/new`}
              back={base}
              label="Add schedule"
            >
              <label className="block">
                Asset
                <select
                  className={FIELD}
                  defaultValue={
                    active.find((item) => item.id === asset)?.id ?? ""
                  }
                  name="asset_id"
                  required
                >
                  <option value="">Choose an asset</option>
                  {active.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} ({item.code})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                Template
                <select className={FIELD} name="template_id" required>
                  <option value="">Choose a template</option>
                  {templates.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                First due (Grenada date)
                <input
                  className={FIELD}
                  defaultValue={grenadaToday()}
                  max="9900-12-31"
                  name="first_due"
                  required
                  type="date"
                />
              </label>
              <label className="block">
                Repeat every
                <input
                  className={FIELD}
                  max={1000}
                  min={1}
                  name="every"
                  required
                  step={1}
                  type="number"
                />
              </label>
              <label className="block">
                Interval unit
                <select className={FIELD} defaultValue="months" name="unit">
                  <option value="days">Days</option>
                  <option value="weeks">Weeks</option>
                  <option value="months">Months</option>
                </select>
              </label>
            </SaveForm>
          ) : (
            <div>
              <a className={LINK} href={base}>
                All schedules
              </a>
            </div>
          )}
        </>
      )}
    </MaintenanceFrame>
  );
}

export async function EditSchedule({ params }: RecordProps) {
  const { org, id } = await params;
  const root = `/${encodeURIComponent(org)}`;
  const base = `${root}/schedules`;
  return (
    <MaintenanceFrame
      keys={["schedules.read", "schedules.update"]}
      org={org}
      path={`${base}/${encodeURIComponent(id)}/edit`}
      read={async (api, has) => {
        const key = safeId(id);
        const schedule = (await allSchedules(api)).find(
          (row) => row.id === key
        );
        if (!schedule) throw new OpsApiError(404);
        const template = has("templates.read")
          ? (await api.templates().catch(() => null))?.find(
              (item) => item.id === schedule.template_id
            )
          : undefined;
        return { schedule, template };
      }}
      title="Change schedule"
    >
      {({ schedule, template }) => (
        <>
          {template ? (
            <h2 className="text-lg font-semibold wrap-anywhere">
              {template.title}
            </h2>
          ) : null}
          <p className="wrap-anywhere">{schedule.place}</p>
          <p>
            First due{" "}
            <time dateTime={schedule.first_due}>{schedule.first_due}</time>
          </p>
          <ScheduleDates schedule={schedule} />
          <p>{schedule.active ? "Active" : "Paused"}</p>
          <p>
            Pausing stops new orders. Resuming keeps the original Grenada dates
            and interval.
          </p>
          <SaveForm
            action={`/api/org${root}/maintenance/schedules/${encodeURIComponent(id)}`}
            back={base}
            label={schedule.active ? "Pause schedule" : "Resume schedule"}
          >
            <input
              name="active"
              type="hidden"
              value={schedule.active ? "no" : "yes"}
            />
          </SaveForm>
        </>
      )}
    </MaintenanceFrame>
  );
}

export async function NewTemplate({ params }: PageProps) {
  const { org } = await params;
  const root = `/${encodeURIComponent(org)}`;
  return (
    <MaintenanceFrame
      keys={templateKeys}
      org={org}
      path={`${root}/templates/new`}
      read={async () => null}
      title="Add work template"
    >
      {() => (
        <SaveForm
          action={`/api/org${root}/maintenance/templates/new`}
          back={`${root}/schedules/new`}
          label="Add template"
        >
          <TextField label="Work order title" maxLength={200} name="title" />
          <label className="block">
            Work instructions
            <textarea
              className={FIELD}
              maxLength={10_000}
              name="description"
              rows={5}
            />
          </label>
        </SaveForm>
      )}
    </MaintenanceFrame>
  );
}
