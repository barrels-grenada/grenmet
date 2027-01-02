import type { WorkOrderAssetPublic } from "@barrelsgd/api-client";

const ID = "[A-Za-z0-9_-]{1,100}";
const POST = new RegExp(
  `^maintenance/(?:(assets|schedules)/(new|${ID})|templates/new)$`,
  "u"
);

export const MAINTENANCE_PAGE = new RegExp(
  `^/[A-Za-z0-9-]{1,100}/(?:assets(?:/${ID}(?:/edit)?)?|schedules(?:/new|/${ID}/edit)?|templates/new)$`,
  "u"
);

export function maintenanceFormPage(org: string, route: string) {
  const match = POST.exec(route);
  if (!match) return null;
  const [, kind, id] = match;
  const base = `/${encodeURIComponent(org)}`;
  if (!kind) return `${base}/templates/new`;
  return `${base}/${kind}/${id}${id === "new" ? "" : "/edit"}`;
}

export const MAINTENANCE_SUBJECT = {
  "asset-save": "The asset is saved.",
  "schedule-save": "The schedule is saved.",
  "template-save": "The template is saved.",
} as const;

export const NO_CHANGES = "Nothing was changed.";
export const TEMPLATE_UNAVAILABLE = "Template name unavailable";

export function scheduleAssetName(
  id: string | null | undefined,
  asset?: WorkOrderAssetPublic
) {
  if (!id) return "No asset";
  if (!asset) return "Asset state unknown";
  return asset.in_service ? asset.name : `${asset.name} (Retired)`;
}

export const scheduleKeys = [
  "schedules.read",
  "schedules.create",
  "assets.read",
  "templates.read",
];
export const templateKeys = [...scheduleKeys, "templates.create"];

export const SCHEDULE_UPDATE = "schedules.update";
export const SCHEDULE_END = "schedules.end";
