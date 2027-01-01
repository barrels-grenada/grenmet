/** Drafts belong to one account and live in this document's memory. */
type Values = string[];
interface Change {
  before: Values;
  value: Values;
}
interface Words {
  fields: [string, Change][];
  privacy?: boolean;
  request: string | null;
}

const words = new Map<string, Words>();
let owner: string | undefined;

export function keepFor(writer: string) {
  if (owner !== writer) dropAllWords();
  owner = writer;
}

export const dropAllWords = () => words.clear();

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const CHOICE = 'input[type="checkbox"], input[type="radio"]';
const EXCLUDED =
  '[data-no-draft], :disabled, input:is([type="hidden"], [type="file"], [type="password"], [type="submit"], [type="reset"], [type="button"], [type="image"])';

function fieldsOf(form: HTMLFormElement) {
  return [...form.elements].filter(
    (field): field is Field =>
      (field instanceof HTMLInputElement ||
        field instanceof HTMLSelectElement ||
        field instanceof HTMLTextAreaElement) &&
      Boolean(field.name) &&
      !field.matches(EXCLUDED)
  );
}

function fieldValues(field: Field): Values {
  if (field instanceof HTMLSelectElement) {
    return [...field.selectedOptions].map((option) => option.value);
  }
  return field instanceof HTMLInputElement &&
    field.matches(CHOICE) &&
    !field.checked
    ? []
    : [field.value];
}

function snapshot(groups: Map<string, Field[]>) {
  return new Map(
    [...groups].map(([name, fields]) => [name, fields.flatMap(fieldValues)])
  );
}

const equal = (a: Values, b: Values) => JSON.stringify(a) === JSON.stringify(b);

function fillField(field: Field, value: Values) {
  if (field instanceof HTMLSelectElement) {
    for (const option of field.options) {
      option.selected = value.includes(option.value);
    }
  } else if (field instanceof HTMLInputElement && field.matches(CHOICE)) {
    field.checked = value.includes(field.value);
  } else {
    field.value = value[0] ?? "";
  }
}

function canFill(field: Field, value: Values) {
  if (!(field instanceof HTMLSelectElement)) return true;
  const available = [...field.options].filter(
    (option) => !option.matches(":disabled")
  );
  return value.every((item) =>
    available.some((option) => option.value === item)
  );
}

const PAGE_STATE =
  /^(?:writer|request|version|revision|round|seen(?:_key)?|was_.*|shown(?:\..*)?|state_key|latest|replaces|items|conditions_version|list_version|page)$/u;

function formKey(form: HTMLFormElement) {
  const identity = [...form.elements].flatMap((field) => {
    if (
      !(field instanceof HTMLInputElement || field instanceof HTMLButtonElement)
    )
      return [];
    const { name, type, value } = field;
    return name &&
      !field.hasAttribute("data-no-draft") &&
      (type === "submit" || (type === "hidden" && !PAGE_STATE.test(name)))
      ? [[name, value]]
      : [];
  });
  return JSON.stringify([
    window.location.pathname,
    form.getAttribute("action"),
    form.dataset.draftKey,
    identity.sort(),
  ]);
}

function restoreFields(
  kept: Words,
  groups: Map<string, Field[]>,
  baseline: Map<string, Values>
) {
  let returned: "restored" | "changed" | undefined;
  for (const [name, { before, value }] of kept.fields) {
    const fields = groups.get(name);
    const shown = baseline.get(name);
    if (!(fields && shown && fields.every((field) => canFill(field, value))))
      continue;
    for (const field of fields) fillField(field, value);
    if (equal(shown, before)) returned ??= "restored";
    else returned = "changed";
  }
  return returned;
}

/** Capture what this render showed, then overlay only the person's edits. */
export function openWords(form: HTMLFormElement, writer: string) {
  keepFor(writer);
  const key = formKey(form);
  // A form without a unique identity has nowhere to keep a draft.
  if (
    [
      ...document.querySelectorAll<HTMLFormElement>("form[data-keeps-words]"),
    ].some((other) => other !== form && formKey(other) === key)
  )
    return;
  const groups = Map.groupBy(fieldsOf(form), ({ name }) => name);
  let baseline = snapshot(groups);
  const privacy = form.querySelector<HTMLInputElement>("[data-draft-privacy]");
  const canKeepPrivacy = () =>
    privacy?.matches(
      'input[type="checkbox"]:enabled[name="private"][value="true"]'
    );
  const kept = words.get(key);
  let returned: "restored" | "changed" | undefined;
  if (kept && (kept.privacy === undefined || canKeepPrivacy())) {
    if (privacy && kept.privacy !== undefined) privacy.checked = kept.privacy;
    returned = restoreFields(kept, groups, baseline);
  }
  if (kept && !returned) words.delete(key);

  return {
    returned,
    request: returned ? kept?.request : null,
    drop() {
      if (owner === writer) words.delete(key);
    },
    restart() {
      if (owner !== writer) return;
      words.delete(key);
      baseline = snapshot(Map.groupBy(fieldsOf(form), ({ name }) => name));
    },
    keep() {
      if (owner !== writer) return;
      if (privacy && !canKeepPrivacy()) {
        words.delete(key);
        return;
      }
      const fields: Words["fields"] = [];
      for (const [name, group] of Map.groupBy(
        fieldsOf(form),
        (field) => field.name
      )) {
        const before = baseline.get(name);
        const value = group.flatMap(fieldValues);
        if (before && !equal(value, before))
          fields.push([name, { before, value }]);
      }
      if (fields.length === 0) {
        words.delete(key);
        return;
      }
      const request = form.querySelector<HTMLInputElement>(
        'input[type="hidden"][name="request"]'
      );
      words.set(key, {
        fields,
        privacy: privacy?.checked,
        request: request?.value ?? null,
      });
    },
  };
}
