/** Drafts belong to one account and live in this document's memory. */
type Values = string[];
interface Change {
  before: Values;
  label: string;
  start?: boolean;
  text: string;
  value: Values;
}
interface Words {
  fields: [string, Change][];
  privacy?: boolean;
  request: string | null;
  sending?: symbol;
  versions: string;
}

const words = new Map<string, Words>();
const listeners = new Map<
  string,
  (clear: boolean, saved: Set<string>) => void
>();

let owner: string | undefined;

export function keepFor(writer: string) {
  if (owner !== writer) dropAllWords();
  owner = writer;
}

export const dropAllWords = () => words.clear();

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const CHOICE = 'input[type="checkbox"], input[type="radio"]';
const START = "[data-draft-start]";
const startsHere = (fields: Field[]) =>
  fields.some((field) => field.matches(START));
const EXCLUDED =
  '[data-no-draft], :disabled, input:is([type="hidden"], [type="file"], [type="password"], [type="submit"], [type="reset"], [type="button"], [type="image"])';

function fieldsOf(form: HTMLFormElement) {
  return [...form.elements].filter(
    (field): field is Field =>
      (field instanceof HTMLInputElement ||
        field instanceof HTMLSelectElement ||
        field instanceof HTMLTextAreaElement) &&
      Boolean(field.name) &&
      (!field.matches(EXCLUDED) ||
        field.matches(
          'input[type="hidden"][data-draft-start]:not([data-no-draft]):enabled'
        ))
  );
}

function groupFields(form: HTMLFormElement) {
  const groups = new Map<string, Field[]>();
  for (const field of fieldsOf(form)) {
    const group = groups.get(field.name);
    if (group) group.push(field);
    else groups.set(field.name, [field]);
  }
  return groups;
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
const edited = ({ before, start, value }: Change) =>
  !(start && equal(before, value));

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
  if (field instanceof HTMLInputElement && field.type === "hidden") {
    return equal(fieldValues(field), value);
  }
  if (!(field instanceof HTMLSelectElement)) return true;
  const available = [...field.options].filter(
    (option) => !option.matches(":disabled")
  );
  return value.every((item) =>
    available.some((option) => option.value === item)
  );
}

const VERSION =
  /^(?:version|revision|round|seen(?:_key)?|state_key|list_version)$/u;

function versionsOf(form: HTMLFormElement) {
  return JSON.stringify(
    [...form.elements].flatMap((field) =>
      field instanceof HTMLInputElement &&
      field.type === "hidden" &&
      VERSION.test(field.name)
        ? [[field.name, field.value]]
        : []
    )
  );
}

const PAGE_STATE =
  /^(?:writer|request|version|revision|round|seen(?:_key)?|was_.*|shown(?:\..*)?|state_key|latest|replaces|items|conditions_version|list_version|opened_at|page)$/u;

function formKey(form: HTMLFormElement) {
  const identity = [...form.elements].flatMap((field) => {
    if (
      !(field instanceof HTMLInputElement || field instanceof HTMLButtonElement)
    )
      return [];
    const { name, type, value } = field;
    return name &&
      !field.matches("[data-no-draft], [data-draft-start]") &&
      (type === "submit" || (type === "hidden" && !PAGE_STATE.test(name)))
      ? [[name, value]]
      : [];
  });
  return JSON.stringify([
    window.location.pathname,
    form.getAttribute("action")?.split("?", 1)[0],
    form.dataset.draftKey,
    identity.sort(),
  ]);
}

const SPACE = /\s+/gu;
const tidy = (text: string) => text.replace(SPACE, " ").trim();

function fieldLabel(field: Field) {
  const ids = field.getAttribute("aria-labelledby")?.trim().split(SPACE);
  const referred = ids?.map((id) => document.getElementById(id)?.textContent);
  const labels = [...(field.labels ?? [])].map((label) => {
    const copy = label.cloneNode(true) as HTMLLabelElement;
    for (const control of copy.querySelectorAll(
      'input, select, textarea, [aria-hidden="true"]'
    )) {
      control.remove();
    }
    return copy.textContent;
  });
  return (
    tidy(referred?.join(" ") ?? "") ||
    tidy(field.getAttribute("aria-label") ?? "") ||
    tidy(labels.join(" ")) ||
    field.name.split("_").join(" ")
  );
}

function currentText(field: Field) {
  if (field instanceof HTMLSelectElement) {
    return [...field.selectedOptions].map((option) => option.label || "empty");
  }
  if (field.matches(CHOICE)) {
    return fieldValues(field).map(() => fieldLabel(field));
  }
  return [field.dataset.draftStart || field.value || "empty"];
}

function currentField(fields: Field[]) {
  const [first] = fields;
  const legend =
    fields.length > 1 && first?.matches(CHOICE)
      ? first.closest("fieldset")?.querySelector("legend")?.textContent
      : null;
  return {
    label: tidy(legend ?? "") || fields.map(fieldLabel).join(" / "),
    text: fields.flatMap(currentText).join(", ") || "empty",
  };
}

function restoreFields(
  edits: Words["fields"],
  groups: Map<string, Field[]>,
  baseline: Map<string, Values>
) {
  const restored = new Map<string, Values>();
  const conflicts = new Map<string, ReturnType<typeof currentField>>();
  const unavailable = new Map<string, Change>();
  for (const [name, change] of edits) {
    const { before, start, value } = change;
    const fields = groups.get(name);
    const shown = baseline.get(name);
    const hasChoices = fields?.every((field) => field.matches(CHOICE));
    if (
      !(fields && shown && fields.every((field) => canFill(field, value))) ||
      (hasChoices &&
        !value.every((item) => fields.some((field) => field.value === item)))
    ) {
      unavailable.set(name, change);
      continue;
    }
    restored.set(name, before);
    if (!(start || equal(shown, before)))
      conflicts.set(name, currentField(fields));
    for (const field of fields) fillField(field, value);
  }
  return { conflicts, restored, unavailable };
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
  const groups = groupFields(form);
  let baseline = snapshot(groups);
  const pageVersions = versionsOf(form);
  const privacy = form.querySelector<HTMLInputElement>("[data-draft-privacy]");
  const canKeepPrivacy = () =>
    privacy?.matches(
      'input[type="checkbox"]:enabled[name="private"][value="true"]'
    );
  const kept = words.get(key);
  const canRestore = kept && (kept.privacy === undefined || canKeepPrivacy());
  const { conflicts, restored, unavailable } = restoreFields(
    canRestore ? kept.fields : [],
    groups,
    baseline
  );
  if (canRestore && privacy && kept.privacy !== undefined) {
    privacy.checked = kept.privacy;
  }
  const hasWords = restored.size > 0 || unavailable.size > 0;
  let firstVersions = hasWords
    ? (kept?.versions ?? pageVersions)
    : pageVersions;
  const returned = hasWords
    ? {
        conflicts: [...conflicts].map(([name, current]) => ({
          name,
          ...current,
        })),
        recordChanged: firstVersions !== pageVersions,
        unanswered: Boolean(kept?.sending),
        unavailable: [...unavailable].map(([name, { label, text }]) => ({
          name,
          label,
          text,
        })),
      }
    : undefined;
  if (kept && !returned) words.delete(key);

  function drop() {
    if (owner !== writer) return;
    words.delete(key);
    restored.clear();
    conflicts.clear();
    unavailable.clear();
    firstVersions = versionsOf(form);
  }

  function keep(nextRequest?: string) {
    if (owner !== writer) return;
    if (privacy && !canKeepPrivacy()) {
      drop();
      return;
    }
    const fields = new Map(unavailable);
    for (const [name, group] of groupFields(form)) {
      const before = restored.get(name) ?? baseline.get(name);
      const value = group.flatMap(fieldValues);
      const start = startsHere(group);
      if (!before) continue;
      if (
        conflicts.has(name) ||
        !equal(value, before) ||
        (start && !fields.has(name))
      ) {
        fields.set(name, { before, start, value, ...currentField(group) });
      }
    }
    if (![...fields.values()].some(edited)) {
      drop();
      return;
    }
    const request = form.querySelector<HTMLInputElement>(
      'input[type="hidden"][name="request"]'
    );
    words.set(key, {
      fields: [...fields],
      privacy: privacy?.checked,
      request: nextRequest ?? request?.value ?? null,
      sending: words.get(key)?.sending,
      versions: firstVersions,
    });
  }

  return {
    begin() {
      keep();
      const sent = words.get(key);
      if (!sent || owner !== writer) return;
      const sending = Symbol("form send");
      sent.sending = sending;
      return (saved: boolean) => {
        const current = words.get(key);
        if (owner !== writer || current?.sending !== sending) return;
        current.sending = undefined;
        if (form.isConnected) return;
        const sentFields = new Map(sent.fields);
        const savedFields = new Set<string>();
        if (saved) {
          current.fields = current.fields.filter(([name, { value }]) => {
            const sentValue = sentFields.get(name)?.value;
            if (!(sentValue && equal(sentValue, value))) return true;
            savedFields.add(name);
            return false;
          });
        }
        const clear =
          saved && !current.fields.some(([, change]) => edited(change));
        if (clear) words.delete(key);
        listeners.get(key)?.(clear, savedFields);
      };
    },
    listen(settled: (clear: boolean, saved: Set<string>) => void) {
      const active = (clear: boolean, saved: Set<string>) => {
        for (const name of clear ? groups.keys() : saved) {
          restored.delete(name);
          conflicts.delete(name);
          unavailable.delete(name);
          for (const field of groups.get(name) ?? []) {
            fillField(field, baseline.get(name) ?? []);
          }
        }
        if (clear) {
          if (privacy) privacy.checked = privacy.defaultChecked;
          drop();
        }
        settled(clear, saved);
      };
      listeners.set(key, active);
      return () => {
        if (listeners.get(key) === active) listeners.delete(key);
      };
    },
    returned,
    request: returned ? kept?.request : null,
    get needsChoice() {
      return conflicts.size > 0;
    },
    choose(useCurrent: boolean) {
      if (owner !== writer) return;
      if (useCurrent) {
        for (const name of conflicts.keys()) {
          const value = baseline.get(name) ?? [];
          for (const field of groups.get(name) ?? []) fillField(field, value);
        }
      }
      for (const [name, fields] of groups) {
        if (!startsHere(fields)) {
          restored.delete(name);
        }
      }
      conflicts.clear();
      firstVersions = versionsOf(form);
      keep();
    },
    drop,
    restart() {
      if (owner !== writer) return;
      drop();
      baseline = snapshot(groupFields(form));
    },
    keep,
  };
}

/** A readable answer settles what the draft says about its send. */
export async function readFormAnswer<
  Answer extends { kind?: string; message?: string },
>(response: Response, settle: (saved: boolean) => void): Promise<Answer> {
  const { status } = response;
  const answer = (status === 401 ? {} : await response.json()) as Answer;
  const kind = answer?.kind;
  if (kind === "unsure") return answer;
  if (
    !answer ||
    typeof answer !== "object" ||
    Array.isArray(answer) ||
    !(kind || answer.message || [201, 401, 403, 413].includes(status))
  ) {
    throw new Error("No form answer");
  }
  settle(status === 201 || kind === "ok" || kind === "partial");
  return answer;
}
