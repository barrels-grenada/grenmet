import type {
  TenancyDocumentKind,
  TenancyDocumentPublic,
  TenancyHandoverKind,
  TenancyItemKind,
  TenancyPublic,
  TenancyStatus,
  TenancyUnitKind,
} from "@barrelsgd/api-client";

export const STATUS_WORDS: Record<TenancyStatus, string> = {
  active: "Active",
  draft: "Draft",
  ended: "Ended",
  ending: "Notice given",
};

export const UNIT_WORDS: Record<TenancyUnitKind, string> = {
  cargo: "Cargo space",
  counter: "Counter",
  land: "Land",
  office: "Office",
  other: "Something else",
  shop: "Shop",
  storage: "Storage",
};

export const DOCUMENT_WORDS: Record<TenancyDocumentKind, string> = {
  agreement: "Agreement",
  insurance: "Insurance",
  other: "Something else",
};

export const ITEM_WORDS: Record<TenancyItemKind, string> = {
  equipment: "Equipment",
  key: "Key",
};

export const CHECK_WORDS: Record<TenancyHandoverKind, string> = {
  "move-in": "Move-in check",
  "move-out": "Move-out check",
};

const RUNNING: ReadonlySet<TenancyStatus> = new Set(["active", "ending"]);

export const running = ({ status }: TenancyPublic) => RUNNING.has(status);

/** The end date is the first day the unit is free again. */
export const overdue = (lease: TenancyPublic, today: string) =>
  running(lease) && lease.end_date <= today;

/** How near an end date the list warns of it: the days of the filter as well. */
export const ENDING_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

/** It ends within these days, and has not ended yet: that says more (`overdue`). */
export const endsSoon = (lease: TenancyPublic, today: string) =>
  running(lease) &&
  !overdue(lease, today) &&
  Date.parse(lease.end_date) - Date.parse(today) <= ENDING_DAYS * DAY_MS;

/** The last day of the insurance that counts, or null when there is none. */
export function insuredUntil(documents: TenancyDocumentPublic[]) {
  const ends = documents.flatMap((one) =>
    one.kind === "insurance" && !one.withdrawn_at && one.expiry_date
      ? [one.expiry_date]
      : []
  );
  return ends.sort().at(-1) ?? null;
}
