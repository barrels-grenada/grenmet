import { createHash } from "node:crypto";
import type { Criterion, Section } from "@barrelsgd/api-client";
import { criterionSchema } from "@barrelsgd/api-client";

/** The changes to a draft checklist, each on what FastAPI holds now. */

export const NEW_PART = "+new";

export type Refused = "changed" | "last" | "twice";
/** The sections after a change; the same list when it was made already. */
export type Changed = Section[] | Refused;

/**
 * A short print of what the person saw of one part. The write compares it with a
 * fresh read, so nobody replaces another person's words without knowing, and two
 * people can still work on different points.
 */
export function print(part: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(part ?? null))
    .digest("base64url")
    .slice(0, 22);
}

/** The key of a new point or part: sent twice, it is still one. */
const keyFor = (kind: "p" | "s", request: string) =>
  `${kind}_${request.replaceAll("-", "")}`;

export function findPoint(sections: Section[], key: string) {
  for (const section of sections) {
    const point = section.criteria.find((criterion) => criterion.key === key);
    if (point) return { point, section };
  }
  return null;
}

/** Whether an answer to this point can be a fault, by FastAPI's rule. */
export function canFail(point: Criterion): boolean {
  if (point.kind === "number") {
    return point.min_value != null || point.max_value != null;
  }
  if (point.kind === "choice") {
    return (point.choices ?? []).some((choice) => choice.fails);
  }
  return point.kind === "pass_fail";
}

/** The points FastAPI refuses to publish: a fault needs a level and a name. */
export function unfinished(sections: Section[]): Criterion[] {
  return sections
    .flatMap((section) => section.criteria)
    .filter(
      (point) => canFail(point) && !(point.severity && point.fault_label)
    );
}

const withoutEmpty = (sections: Section[]) =>
  sections.filter((section) => section.criteria.length > 0);

const without = (sections: Section[], key: string) =>
  sections.map((section) => ({
    ...section,
    criteria: section.criteria.filter((point) => point.key !== key),
  }));

interface PointChange {
  /** The point that is changed; none for a new one. */
  key?: string | undefined;
  /** The title of a new part, when `section` is `NEW_PART`. */
  new_section?: string | undefined;
  point: Omit<Criterion, "key">;
  request: string;
  section: string;
  seen?: string | undefined;
}

/** The form asks for the faults apart, so an order that mixed them is kept. */
function choicesOf(given: Omit<Criterion, "key">, before?: Criterion) {
  const sorted = (point?: Pick<Criterion, "choices">) =>
    JSON.stringify(
      [false, true].map((fails) =>
        (point?.choices ?? [])
          .filter((choice) => Boolean(choice.fails) === fails)
          .map((choice) => choice.value)
      )
    );
  return before && sorted(before) === sorted(given)
    ? before.choices
    : given.choices;
}

/** Sent again after a lost answer: what it asks for stands already. */
function isMade(
  found: { point: Criterion; section: Section },
  point: Criterion,
  target: string,
  change: PointChange
): boolean {
  return (
    found.section.key === target &&
    (change.section !== NEW_PART ||
      found.section.title === change.new_section) &&
    print(criterionSchema.parse(point)) ===
      print(criterionSchema.parse(found.point))
  );
}

export function savePoint(sections: Section[], change: PointChange): Changed {
  const key = change.key ?? keyFor("p", change.request);
  const found = findPoint(sections, key);
  const point: Criterion = {
    ...change.point,
    choices: choicesOf(change.point, found?.point),
    key,
  };
  const target =
    change.section === NEW_PART ? keyFor("s", change.request) : change.section;
  if (found && isMade(found, point, target, change)) return sections;
  // Sent again with other words: those would be lost without a word.
  if (!change.key && found) return "twice";
  if (change.key && (!found || print(found.point) !== change.seen)) {
    return "changed";
  }
  if (found?.section.key === target) {
    return sections.map((section) => ({
      ...section,
      criteria: section.criteria.map((c) => (c.key === key ? point : c)),
    }));
  }
  const rest = without(sections, key);
  if (change.section === NEW_PART) {
    const part = {
      criteria: [point],
      key: target,
      title: change.new_section ?? "",
    };
    return withoutEmpty([...rest, part]);
  }
  if (!rest.some((section) => section.key === target)) return "changed";
  return withoutEmpty(
    rest.map((section) =>
      section.key === target
        ? { ...section, criteria: [...section.criteria, point] }
        : section
    )
  );
}

export function removePoint(
  sections: Section[],
  { key, seen }: { key: string; seen: string }
): Changed {
  const found = findPoint(sections, key);
  if (!found) return sections;
  if (print(found.point) !== seen) return "changed";
  const left = withoutEmpty(without(sections, key));
  return left.length > 0 ? left : "last";
}

export function renamePart(
  sections: Section[],
  { key, seen, title }: { key: string; seen: string; title: string }
): Changed {
  const part = sections.find((section) => section.key === key);
  if (part?.title === title) return sections;
  if (!part || print(part.title) !== seen) return "changed";
  return sections.map((section) =>
    section.key === key ? { ...section, title } : section
  );
}

/**
 * One place up or down from where the page showed it. Sent again after a lost
 * answer it is there already, and must not move a second time.
 */
function moved<T extends { key: string }>(
  list: T[],
  { at, key, to }: { at: number; key: string; to: "down" | "up" }
): T[] | "changed" {
  const next = to === "up" ? at - 1 : at + 1;
  const now = list.findIndex((item) => item.key === key);
  if (now === next) return list;
  const [one, other] = [list[at], list[next]];
  if (now !== at || !(one && other)) return "changed";
  return list.with(at, other).with(next, one);
}

/** A point moves inside its part; a part moves whole. */
export function move(
  sections: Section[],
  {
    at,
    key,
    to,
    what,
  }: { at: number; key: string; to: "down" | "up"; what: "part" | "point" }
): Changed {
  if (what === "part") return moved(sections, { at, key, to });
  const part = findPoint(sections, key)?.section;
  if (!part) return "changed";
  const criteria = moved(part.criteria, { at, key, to });
  if (criteria === "changed") return criteria;
  return criteria === part.criteria
    ? sections
    : sections.map((section) =>
        section === part ? { ...section, criteria } : section
      );
}
