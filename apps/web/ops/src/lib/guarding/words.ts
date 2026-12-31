import type { GuardReportKind } from "@barrelsgd/api-client";

/** How many rows a list shows at once. */
export const PAGE_SIZE = 25;

export const KIND_WORDS: Record<GuardReportKind, string> = {
  prohibited_item: "Prohibited item found",
  unattended_item: "Unattended item",
  suspected_device: "Suspected device",
  unauthorised_access: "Unauthorised access",
  unlawful_interference: "Act or attempt against an aircraft or the airport",
  behaviour: "Behaviour of a person",
  detention: "Person detained or handed to the police",
  threat: "Threat",
  damage: "Damage to a fence, door, lock or equipment",
  patrol: "Problem found on a round",
  other: "Something else",
};

/** The name of an account, or words for one that shows none. */
export const nameOf = (person: { name?: string | null } | null | undefined) =>
  person?.name ?? "A person without a name in the system";

export const count = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

export interface Walked {
  complete: number;
  per_shift?: number | null;
  stopped: number;
  walking: number;
}

/** "1 of 3 rounds complete, 1 stopped early, 1 under way". */
export function roundWords({ complete, per_shift, stopped, walking }: Walked) {
  const parts = [
    per_shift
      ? `${complete} of ${count(per_shift, "round")} complete`
      : `${count(complete, "round")} complete`,
  ];
  if (stopped) parts.push(`${stopped} stopped early`);
  if (walking) parts.push(`${walking} under way`);
  return parts.join(", ");
}
