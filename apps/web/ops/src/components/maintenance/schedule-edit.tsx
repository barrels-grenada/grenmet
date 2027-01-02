import { FIELD, LINK } from "@/components/report-frame";
import { OpsApiError } from "@/lib/api";
import {
  SCHEDULE_END,
  SCHEDULE_UPDATE,
  scheduleKeys,
  templateKeys,
} from "@/lib/maintenance/pages";
import type { ScheduleRead } from "@/lib/maintenance/schedule-state";
import { hasScheduleState } from "@/lib/maintenance/schedule-state";
import { shortDay } from "@/lib/report-format";
import type { PageProps, RecordProps } from "./parts";
import {
  MaintenanceFrame,
  SaveForm,
  ScheduleDates,
  scheduleState,
  TextField,
} from "./parts";
import {
  CatalogLinks,
  catalogPages,
  catalogs,
  ScheduleFields,
} from "./schedule-fields";
import { VersionedSave } from "./versioned-save";

export async function NewSchedule({ params, searchParams }: PageProps) {
  const [{ org }, asked] = await Promise.all([params, searchParams]);
  const root = `/${encodeURIComponent(org)}`;
  const base = `${root}/schedules`;
  const path = `${base}/new${typeof asked.asset === "string" ? `?asset=${encodeURIComponent(asked.asset)}` : ""}`;
  const pages = catalogPages(asked);
  return (
    <MaintenanceFrame
      keys={scheduleKeys}
      org={org}
      path={path}
      read={async (api, has) => {
        const choices = await catalogs(api, has, pages);
        if (
          typeof asked.asset === "string" &&
          !choices.active.some((item) => item.id === asked.asset)
        ) {
          const selected = await api.asset(asked.asset);
          if (!selected.in_service)
            return { ...choices, retired: true, addTemplate: false };
          choices.active.unshift(selected);
        }
        return {
          ...choices,
          retired: false,
          addTemplate: has("templates.create"),
        };
      }}
      title="Add schedule"
    >
      {(choices) =>
        choices.retired ? (
          <p role="status">
            This asset is retired. A schedule cannot be added to it.
          </p>
        ) : (
          <>
            {choices.addTemplate ? (
              <div>
                <a className={LINK} href={`${root}/templates/new`}>
                  Add template
                </a>
              </div>
            ) : null}
            <CatalogLinks choices={choices} pages={pages} path={path} />
            {choices.templates.length ? (
              <SaveForm
                action={`/api/org${root}/maintenance/schedules/new`}
                back={base}
                label="Add schedule"
                once={crypto.randomUUID()}
              >
                <ScheduleFields asset={asked.asset} choices={choices} />
              </SaveForm>
            ) : (
              <p>A work template is required to set a schedule.</p>
            )}
          </>
        )
      }
    </MaintenanceFrame>
  );
}

export async function EditSchedule({ params, searchParams }: RecordProps) {
  const [{ org, id }, asked] = await Promise.all([params, searchParams]);
  const root = `/${encodeURIComponent(org)}`;
  const base = `${root}/schedules`;
  const key = encodeURIComponent(id);
  const path = `${base}/${key}/edit`;
  const action = `/api/org${root}/maintenance/schedules/${key}`;
  const pages = catalogPages(asked);
  const confirming = asked.confirm === "end";
  return (
    <MaintenanceFrame
      keys={["schedules.read"]}
      org={org}
      path={confirming ? `${path}?confirm=end` : path}
      read={async (api, has) => {
        const edit = has(SCHEDULE_UPDATE);
        const end = has(SCHEDULE_END);
        if (!(edit || end) || (confirming && !end)) throw new OpsApiError(403);
        const schedule = await api.schedule(id);
        const choices =
          edit && !confirming && hasScheduleState(schedule) && !schedule.ended
            ? await catalogs(api, has, pages)
            : undefined;
        const templates =
          schedule.ended && has("templates.read")
            ? await api.templates().catch(() => null)
            : null;
        const endedTemplateTitle = templates?.data.find(
          ({ id: templateId }) => templateId === schedule.template_id
        )?.title;
        return { schedule, choices, end, endedTemplateTitle };
      }}
      title={confirming ? "End schedule" : "Maintenance schedule"}
    >
      {({ schedule, choices, end, endedTemplateTitle }) => (
        <ScheduleDetails
          {...{ schedule, choices, action, path, base, pages, confirming, end }}
          endedTemplateTitle={endedTemplateTitle}
        />
      )}
    </MaintenanceFrame>
  );
}

function ScheduleDetails({
  schedule,
  choices,
  action,
  path,
  base,
  pages,
  confirming,
  end,
  endedTemplateTitle,
}: {
  schedule: ScheduleRead;
  choices?: Awaited<ReturnType<typeof catalogs>>;
  action: string;
  path: string;
  base: string;
  pages: ReturnType<typeof catalogPages>;
  confirming: boolean;
  end: boolean;
  endedTemplateTitle?: string;
}) {
  const names = Object.fromEntries([
    ...(choices?.active ?? []).map((row) => [row.id, row.name]),
    ...(choices?.templates ?? []).map((row) => [row.id, row.title]),
  ]);
  return (
    <>
      <p className="font-semibold wrap-anywhere">
        {names[schedule.template_id] ?? endedTemplateTitle ?? schedule.place}
      </p>
      <p>
        First due{" "}
        <time dateTime={schedule.first_due}>
          {shortDay(schedule.first_due)}
        </time>
      </p>
      <ScheduleDates schedule={schedule} />
      <p>{scheduleState(schedule)}</p>
      <ScheduleActions
        {...{ schedule, choices, action, path, pages, confirming, end, names }}
      />
      <div>
        <a className={LINK} href={confirming ? path : base}>
          {confirming ? "Back to schedule" : "All schedules"}
        </a>
      </div>
    </>
  );
}

function ScheduleActions({
  schedule,
  choices,
  action,
  path,
  pages,
  confirming,
  end,
  names,
}: {
  schedule: ScheduleRead;
  choices?: Awaited<ReturnType<typeof catalogs>>;
  action: string;
  path: string;
  pages: ReturnType<typeof catalogPages>;
  confirming: boolean;
  end: boolean;
  names: Record<string, string>;
}) {
  if (!hasScheduleState(schedule)) return null;
  if (schedule.ended)
    return <p>This schedule has ended. Its work orders remain available.</p>;
  const form = { action, back: path, version: schedule.version, names };
  if (confirming) {
    return end ? (
      <VersionedSave {...form} label="End schedule permanently">
        <input name="step" type="hidden" value="end" />
        <p>
          Ending stops future orders permanently and cannot be undone. Existing
          orders remain available.
        </p>
        <label className="flex min-h-11 items-center gap-2">
          <input name="confirm" required type="checkbox" value="yes" /> End this
          schedule permanently
        </label>
      </VersionedSave>
    ) : null;
  }
  return (
    <>
      {choices ? (
        <>
          <CatalogLinks choices={choices} pages={pages} path={path} />
          <VersionedSave {...form} label="Save schedule">
            <input name="step" type="hidden" value="edit" />
            <ScheduleFields choices={choices} schedule={schedule} />
            <p>
              Changing the first date or interval sets the next due date to the
              first occurrence on or after today in Grenada that comes after all
              dates already issued.
            </p>
          </VersionedSave>
          <section className="space-y-3 border-t pt-4">
            <h2 className="text-lg font-semibold">Schedule state</h2>
            <p>Pausing stops new orders. Resuming keeps the next due date.</p>
            <VersionedSave
              {...form}
              label={schedule.active ? "Pause schedule" : "Resume schedule"}
            >
              <input
                name="step"
                type="hidden"
                value={schedule.active ? "pause" : "resume"}
              />
            </VersionedSave>
          </section>
        </>
      ) : null}
      {end ? (
        <div>
          <a className={LINK} href={`${path}?confirm=end`}>
            End schedule
          </a>
        </div>
      ) : null}
    </>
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
          once={crypto.randomUUID()}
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
