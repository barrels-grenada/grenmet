import type { ClientInstance } from "@barrelsgd/api-client";
import {
  workOrderAssetPublicSchema,
  workOrderSchedulePublicSchema,
  workOrderTemplatePublicSchema,
  workordersCreateAsset,
  workordersCreateSchedule,
  workordersCreateTemplate,
  workordersUpdateAsset,
  workordersUpdateSchedule,
} from "@barrelsgd/api-client";
import type { z } from "zod";
import { handleAction } from "@/lib/action-route";
import { orgRequest } from "@/lib/api";
import { keptTextPage } from "@/lib/kept-text";
import { requireWork } from "@/lib/maintenance/data";
import {
  assetCreate,
  assetUpdate,
  scheduleCreate,
  scheduleUpdate,
  templateCreate,
} from "@/lib/maintenance/inputs";
import {
  MAINTENANCE_SUBJECT,
  maintenanceFormPage,
  scheduleKeys,
  templateKeys,
} from "@/lib/maintenance/pages";
import { write } from "@/lib/org-calls";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; kind: string; id: string }> }
) {
  const { org, kind, id } = await params;
  const back = maintenanceFormPage(org, `maintenance/${kind}/${id}`);
  if (!back) return new Response(null, { status: 404 });
  const formPage = back;
  const base = `/${encodeURIComponent(org)}`;
  function save<S extends z.ZodType>(
    input: S,
    form: keyof typeof MAINTENANCE_SUBJECT,
    keys: string[],
    output: { parse: (data: unknown) => { id: string } },
    run: (client: ClientInstance, body: z.output<S>) => Promise<unknown>,
    to: (id: string) => string
  ) {
    return handleAction(
      request,
      params,
      input,
      form,
      (token, slug, body) =>
        write(token, slug, "This change could not be saved.", async (orgId) => {
          await requireWork(token, orgId, keys);
          const result = await orgRequest(token, orgId, output, (client) =>
            run(client, body)
          );
          return {
            kind: "ok",
            message: MAINTENANCE_SUBJECT[form],
            to: to(result.id),
          };
        }),
      formPage,
      undefined,
      keptTextPage(formPage, (name) =>
        Object.hasOwn(LABELS, name) ? LABELS[name] : undefined
      )
    );
  }

  const asset = (assetId: string) =>
    `${base}/assets/${encodeURIComponent(assetId)}`;
  const schedules = () => `${base}/schedules`;
  if (kind === "assets") {
    return id === "new"
      ? save(
          assetCreate,
          "asset-save",
          ["assets.read", "assets.create"],
          workOrderAssetPublicSchema,
          (client, body) => workordersCreateAsset({ client, body }).unwrap(),
          asset
        )
      : save(
          assetUpdate,
          "asset-save",
          ["assets.read", "assets.update"],
          workOrderAssetPublicSchema,
          (client, body) =>
            workordersUpdateAsset({
              client,
              body,
              path: { asset_id: id },
            }).unwrap(),
          asset
        );
  }
  if (kind === "schedules") {
    return id === "new"
      ? save(
          scheduleCreate,
          "schedule-save",
          scheduleKeys,
          workOrderSchedulePublicSchema,
          (client, body) => workordersCreateSchedule({ client, body }).unwrap(),
          schedules
        )
      : save(
          scheduleUpdate,
          "schedule-save",
          ["schedules.read", "schedules.update"],
          workOrderSchedulePublicSchema,
          (client, body) =>
            workordersUpdateSchedule({
              client,
              body,
              path: { schedule_id: id },
            }).unwrap(),
          schedules
        );
  }
  return save(
    templateCreate,
    "template-save",
    templateKeys,
    workOrderTemplatePublicSchema,
    (client, body) => workordersCreateTemplate({ client, body }).unwrap(),
    () => `${base}/schedules/new`
  );
}

const LABELS: Record<string, string> = {
  asset_id: "Asset",
  code: "Code",
  description: "Description",
  every: "Repeat every",
  first_due: "First due",
  in_service: "State",
  kind: "Kind",
  name: "Name",
  note: "Note",
  place: "Place",
  template_id: "Template",
  title: "Title",
  unit: "Interval unit",
};
