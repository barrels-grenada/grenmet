/** What a form calls a field, by the API's name for it. */
export type FieldLabels = Readonly<Record<string, string>>;

const IES = /ies$/u;
const PLURAL = /s$/u;
const ID = /_id$/u;

/** What one item of a list is called, where the list's own name does not say it. */
const ITEMS: FieldLabels = { offices_to_tell: "office" };

function itemOf(list: string): string {
  return (
    ITEMS[list] ??
    list.replaceAll("_", " ").replace(IES, "y").replace(PLURAL, "")
  );
}

function inWords(name: string): string {
  const words = name.replace(ID, "").replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The words for the field that a refused value belongs to, from the place the API
 * or Zod gives: `["body", "entries", 1, "arrival_time"]` is "Arrival time (entry 2)".
 * Null for a problem of the whole request.
 */
export function fieldLabel(
  place: unknown,
  labels: FieldLabels = {}
): { label: string; name: string } | null {
  if (!Array.isArray(place)) return null;
  const path = place.filter((part) => part !== "body");
  const name = path.findLast((part) => typeof part === "string");
  if (typeof name !== "string") return null;
  const label = labels[name] ?? inWords(name);
  const numbers = path.flatMap((part, at) => {
    if (typeof part !== "number") return [];
    const list = path[at - 1];
    // A number after the field itself: the value is one of a list of plain values.
    const item =
      typeof list === "string" && list !== name ? itemOf(list) : "number";
    return [`${item} ${part + 1}`];
  });
  return {
    label: numbers.length ? `${label} (${numbers.join(", ")})` : label,
    name,
  };
}
