/**
 * What somebody typed and did not send, for the way back to its page. It stays in the
 * memory of the open page: never in the browser's storage, because people share
 * computers. A page that is loaded anew starts empty.
 */
interface Words {
  /** Name and value; of a choice, only what is chosen. */
  fields: [name: string, value: string][];
  /** The form's own id: sent again after coming back, it is still one record. */
  request: string | null;
}

const words = new Map<string, Words>();
let owner: string | undefined;

/** Another person starts with nothing, and ends what the one before left. */
export function keepFor(writer: string) {
  if (owner !== writer) words.clear();
  owner = writer;
}

const isChoice = (field: HTMLInputElement) =>
  field.type === "radio" || field.type === "checkbox";

/** The fields the person fills in; what the page puts in stays as the page says. */
function fieldsOf(form: HTMLFormElement) {
  return [...form.elements].filter(
    (
      field
    ): field is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement =>
      field instanceof HTMLTextAreaElement ||
      field instanceof HTMLSelectElement ||
      (field instanceof HTMLInputElement &&
        field.type !== "hidden" &&
        field.type !== "file")
  );
}

export function keepWords(
  form: HTMLFormElement,
  action: string,
  writer: string
) {
  keepFor(writer);
  const fields = fieldsOf(form)
    .filter(
      (field) =>
        !(field instanceof HTMLInputElement && isChoice(field)) || field.checked
    )
    .map(({ name, value }): [string, string] => [name, value]);
  if (fields.every(([, value]) => value.trim() === "")) {
    words.delete(action);
    return;
  }
  const request = new FormData(form).get("request");
  words.set(action, {
    fields,
    request: typeof request === "string" ? request : null,
  });
}

export const dropWords = (action: string) => words.delete(action);

export const dropAllWords = () => words.clear();

/** Fills the form in as it was left. Null when there was nothing to put in. */
export function bringBack(
  form: HTMLFormElement,
  action: string,
  writer: string
): Words | null {
  keepFor(writer);
  const kept = words.get(action);
  if (!kept) return null;
  let filled = false;
  for (const field of fieldsOf(form)) {
    const values = kept.fields.filter(([name]) => name === field.name);
    if (field instanceof HTMLInputElement && isChoice(field)) {
      field.checked =
        !field.disabled && values.some(([, value]) => value === field.value);
      filled ||= field.checked;
      continue;
    }
    const value = values[0]?.[1];
    if (value === undefined) continue;
    // Somebody who left the team is no choice any more.
    const gone =
      field instanceof HTMLSelectElement &&
      ![...field.options].some((option) => option.value === value);
    if (gone) continue;
    field.value = value;
    filled ||= value.trim() !== "";
  }
  return filled ? kept : null;
}
