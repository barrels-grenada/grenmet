/** The most changes one save takes. */
export const MOST_CHANGES = 20;

const REACHES = ["SELF", "DEPARTMENT", "ALL"] as const;
export type Reach = (typeof REACHES)[number];

const DATE = /^\d{4}-\d{2}-\d{2}$/u;

export interface RoleGift {
  roleId: string;
  scope: Reach;
  /** The last moment of the chosen day in Grenada, or null. */
  until: string | null;
}

export interface GrantGift {
  roleKey: string;
  until: string | null;
}

export interface AccessChanges {
  give: RoleGift[];
  grant: GrantGift[];
  take: string[];
  ungrant: string[];
}

function text(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
}

/** Grenada keeps UTC-4 all year. `undefined`: not a date. */
function endOfDay(date: string): string | null | undefined {
  if (date === "") {
    return null;
  }
  const end = new Date(`${date}T23:59:59-04:00`);
  return DATE.test(date) && !Number.isNaN(end.getTime())
    ? end.toISOString()
    : undefined;
}

/** The ticked changes of the form; null when a field is not one this page draws. */
export function parseAccessForm(data: FormData): AccessChanges | null {
  const strings = (name: string) =>
    data.getAll(name).filter((value) => typeof value === "string");
  const give: RoleGift[] = [];
  for (const roleId of strings("give")) {
    const chosen = text(data, `scope:${roleId}`) || "SELF";
    const scope = REACHES.find((reach) => reach === chosen);
    const until = endOfDay(text(data, `until:${roleId}`));
    if (!scope || until === undefined) {
      return null;
    }
    give.push({ roleId, scope, until });
  }
  const grant: GrantGift[] = [];
  for (const roleKey of strings("grant")) {
    const until = endOfDay(text(data, `until:${roleKey}`));
    if (until === undefined) {
      return null;
    }
    grant.push({ roleKey, until });
  }
  return { give, grant, take: strings("take"), ungrant: strings("ungrant") };
}
