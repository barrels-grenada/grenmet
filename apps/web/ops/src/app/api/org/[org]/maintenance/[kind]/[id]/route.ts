import type {
  ClientInstance,
  WorkOrderScheduleUpdate,
} from "@barrelsgd/api-client";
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
import { OpsApiError, orgRequest } from "@/lib/api";
import { keptTextPage } from "@/lib/kept-text";
import { conflictSnapshot } from "@/lib/maintenance/conflict";
import { maintenanceReader, requireWork } from "@/lib/maintenance/data";
import {
  assetCreate,
  assetUpdate,
  scheduleCreate,
  scheduleUpdate,
  templateCreate,
  unchangedPatch,
} from "@/lib/maintenance/inputs";
import {
  MAINTENANCE_SUBJECT,
  maintenanceFormPage,
  NO_CHANGES,
  SCHEDULE_END,
  SCHEDULE_UPDATE,
  scheduleKeys,
  templateKeys,
} from "@/lib/maintenance/pages";
import { onceHeaders, SEND_AGAIN } from "@/lib/once";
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
    keys: string[] | ((body: z.output<S>) => string[]),
    output: { parse: (data: unknown) => { id: string } },
    run: (client: ClientInstance, body: z.output<S>) => Promise<unknown>,
    to: (id: string) => string,
    unchanged?: (body: z.output<S>) => boolean
  ) {
    return handleAction(
      request,
      params,
      input,
      form,
      (token, slug, body) =>
        write(token, slug, "This change could not be saved.", async (orgId) => {
          const has = await requireWork(
            token,
            orgId,
            typeof keys === "function" ? keys(body) : keys
          );
          if (unchanged?.(body))
            return { kind: "unchanged", message: NO_CHANGES };
          try {
            const result = await orgRequest(token, orgId, output, (client) =>
              run(client, body)
            );
            return {
              kind: "ok",
              message: MAINTENANCE_SUBJECT[form],
              to: to(result.id),
            };
          } catch (error) {
            if (
              !(
                error instanceof OpsApiError &&
                error.status === 409 &&
                id !== "new"
              )
            )
              throw error;
            return conflictSnapshot(
              maintenanceReader(token, orgId),
              kind,
              id,
              body,
              error,
              has
            );
          }
        }).then((result) =>
          id === "new" && result.kind === "unsure"
            ? { ...result, message: SEND_AGAIN }
            : result
        ),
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
          (client, { request: key, ...body }) =>
            workordersCreateAsset({
              client,
              body,
              headers: onceHeaders(key),
            }).unwrap(),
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
          asset,
          unchangedPatch
        );
  }
  if (kind === "schedules") {
    return id === "new"
      ? save(
          scheduleCreate,
          "schedule-save",
          scheduleKeys,
          workOrderSchedulePublicSchema,
          (client, { request: key, ...body }) =>
            workordersCreateSchedule({
              client,
              body,
              headers: onceHeaders(key),
            }).unwrap(),
          schedules
        )
      : save(
          scheduleUpdate,
          "schedule-save",
          ({ step }) => [
            "schedules.read",
            step === "end" ? SCHEDULE_END : SCHEDULE_UPDATE,
          ],
          workOrderSchedulePublicSchema,
          (client, body) =>
            workordersUpdateSchedule({
              client,
              body: schedulePatch(body),
              path: { schedule_id: id },
            }).unwrap(),
          () => formPage,
          unchangedPatch
        );
  }
  return save(
    templateCreate,
    "template-save",
    templateKeys,
    workOrderTemplatePublicSchema,
    (client, { request: key, ...body }) =>
      workordersCreateTemplate({
        client,
        body,
        headers: onceHeaders(key),
      }).unwrap(),
    () => `${base}/schedules/new`
  );
}

function schedulePatch({
  step,
  ...body
}: z.output<typeof scheduleUpdate>): WorkOrderScheduleUpdate {
  if (step === "edit") return body;
  if (step === "end") return { version: body.version, ended: true };
  return { version: body.version, active: step === "resume" };
}

const LABELS: Record<string, string> = {
  code: "Code",
  description: "Description",
  every: "Repeat every",
  first_due: "First due",
  in_service: "State",
  kind: "Kind",
  name: "Name",
  note: "Note",
  place: "Place",
  title: "Title",
  unit: "Interval unit",
};
