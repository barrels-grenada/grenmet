import type {
  WorkOrderAssetPublic,
  WorkOrderSchedulePublic,
} from "@barrelsgd/api-client";
import { FIELD, FIELDS, LINK } from "@/components/controls";
import { grenadaToday } from "@/lib/log-day";
import type { WorkReader } from "@/lib/maintenance/data";
import { scheduleFormValues } from "@/lib/maintenance/inputs";
import {
  scheduleAssetName,
  TEMPLATE_UNAVAILABLE,
} from "@/lib/maintenance/pages";
import type { PageProps } from "./parts";
import { pageNumber } from "./parts";

export function catalogPages(asked: Awaited<PageProps["searchParams"]>) {
  return {
    assetsPage: pageNumber(asked.assetsPage),
    templatesPage: pageNumber(asked.templatesPage),
  };
}

export async function catalogs(
  api: WorkReader,
  has: (key: string) => boolean,
  pages: ReturnType<typeof catalogPages>,
  linkedId?: string | null
) {
  const [assets, templates] = await Promise.all([
    has("assets.read") ? api.assets(pages.assetsPage, 1000) : undefined,
    has("templates.read") ? api.templates(pages.templatesPage) : undefined,
  ]);
  return {
    linked: assets?.data.find((item) => item.id === linkedId),
    active: assets?.data.filter((item) => item.in_service) ?? [],
    templates: templates?.data ?? [],
    assetPages: assets?.total_pages ?? 1,
    templatePages: templates?.total_pages ?? 1,
  };
}

export function CatalogLinks({
  path,
  pages,
  choices,
}: {
  path: string;
  pages: ReturnType<typeof catalogPages>;
  choices: Awaited<ReturnType<typeof catalogs>>;
}) {
  if (choices.assetPages === 1 && choices.templatePages === 1) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {(
        [
          ["assetsPage", choices.assetPages, "asset"],
          ["templatesPage", choices.templatePages, "template"],
        ] as const
      ).flatMap(([key, total, label]) =>
        [pages[key] - 1, pages[key] + 1]
          .filter((page) => page > 0 && page <= total)
          .map((page) => (
            <a
              className={LINK}
              href={`${path}${path.includes("?") ? "&" : "?"}${new URLSearchParams({ ...Object.fromEntries(Object.entries(pages).map(([name, value]) => [name, String(value)])), [key]: String(page) })}`}
              key={`${key}-${page}`}
            >
              {page < pages[key] ? "Previous" : "Next"} {label} choices
            </a>
          ))
      )}
    </div>
  );
}

export function ScheduleFields({
  choices,
  schedule,
  asset,
  linkedAsset,
}: {
  choices: Pick<Awaited<ReturnType<typeof catalogs>>, "active" | "templates">;
  schedule?: WorkOrderSchedulePublic;
  asset?: string;
  linkedAsset?: WorkOrderAssetPublic;
}) {
  const { active, templates } = choices;
  const initial = schedule
    ? scheduleFormValues(schedule)
    : {
        asset_id: "",
        template_id: "",
        place: "",
        first_due: grenadaToday(),
        every: "",
        unit: "months",
      };
  return (
    <>
      <label className="block">
        Asset
        <select
          className={FIELD}
          defaultValue={
            schedule
              ? initial.asset_id
              : (active.find((row) => row.id === asset)?.id ?? "")
          }
          name="asset_id"
        >
          <option value="">No asset</option>
          {initial.asset_id &&
          !active.some((row) => row.id === initial.asset_id) ? (
            <option value={initial.asset_id}>
              {scheduleAssetName(initial.asset_id, linkedAsset)}
            </option>
          ) : null}
          {active.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name} ({row.code})
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        Template
        <select
          className={FIELD}
          defaultValue={initial.template_id}
          name="template_id"
          required
        >
          <option value="">Choose a template</option>
          {initial.template_id &&
          !templates.some((row) => row.id === initial.template_id) ? (
            <option value={initial.template_id}>{TEMPLATE_UNAVAILABLE}</option>
          ) : null}
          {templates.map((row) => (
            <option key={row.id} value={row.id}>
              {row.title}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        Place
        <input
          className={FIELD}
          defaultValue={initial.place}
          maxLength={200}
          name="place"
          required={Boolean(schedule)}
        />
        <span className="text-muted-foreground">
          {schedule
            ? "A place is required. A replacement asset supplies its place if you leave this field unchanged."
            : "Leave blank to use the asset’s place."}
        </span>
      </label>
      <label className="block">
        First due (Grenada date)
        <input
          className={FIELD}
          defaultValue={initial.first_due}
          max="9900-12-31"
          name="first_due"
          required
          type="date"
        />
      </label>
      <div className={FIELDS}>
        <label>
          Repeat every
          <input
            className={FIELD}
            defaultValue={initial.every}
            max={1000}
            min={1}
            name="every"
            required
            step={1}
            type="number"
          />
        </label>
        <label>
          Interval unit
          <select className={FIELD} defaultValue={initial.unit} name="unit">
            <option value="days">Days</option>
            <option value="weeks">Weeks</option>
            <option value="months">Months</option>
          </select>
        </label>
      </div>
    </>
  );
}
