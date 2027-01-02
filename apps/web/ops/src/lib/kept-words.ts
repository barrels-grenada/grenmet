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
  late?: string;
  /** When the page that gave the request number was opened. */
  opened?: string;
  privacy?: boolean;
  request: string | null;
  sends?: Map<symbol, Send>;
  /** A send was started under this request number. */
  tried?: boolean;
  versions: string;
}

interface Send {
  sent: Words;
  underWay: boolean;
}

const words = new Map<string, Words>();
interface Answer {
  forbidden?: boolean;
  kind: "saved" | "partial" | "refused";
  message?: string;
}
export type SettleSend = (answer?: Answer) => void;
export const FIRST_SAVED = "The first send was saved.";
export const PRIVATE_NOTE_REFUSED =
  "The private note was not kept. Write it again.";

type Listener = (
  clear: boolean,
  saved: Set<string>,
  answer?: Answer,
  request?: string
) => void;
const listeners = new Map<string, Listener>();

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
  '[data-no-draft], [data-draft-privacy], :disabled, input:is([type="hidden"], [type="file"], [type="password"], [type="submit"], [type="reset"], [type="button"], [type="image"])';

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

const OPENED = 'input[type="hidden"][name="opened_at"]';

/** Whether two drafts hold the same text and choices. */
function sameWords(a: Words, b: Words) {
  const held = ({ fields, privacy }: Words) =>
    JSON.stringify([
      privacy,
      fields
        .map(([name, { value }]) => [name, value])
        .sort(([one], [other]) => String(one).localeCompare(String(other))),
    ]);
  return held(a) === held(b);
}

/**
 * An answer closes its own send. A save also closes those with no answer that
 * were made before it or held the same text; a later one with other text, or
 * one still under way, stays.
 */
function settleSends(
  sends: Map<symbol, Send>,
  sending: symbol,
  answer?: Answer
) {
  const own = sends.get(sending);
  if (!own) return;
  if (!answer) {
    own.underWay = false;
    return;
  }
  if (answer.kind !== "refused") {
    let older = true;
    for (const [other, send] of sends) {
      if (other === sending) older = false;
      else if (!send.underWay && (older || sameWords(send.sent, own.sent)))
        sends.delete(other);
    }
  }
  sends.delete(sending);
}

/** A saved number is used up: the draft gets a new one, never sent under. */
function renumber(current: Words, answer?: Answer) {
  if (!(answer?.kind === "saved" && current.request)) return;
  current.request = crypto.randomUUID();
  current.opened = undefined;
  current.tried = false;
  return current.request;
}

/** What a late answer still has to say to a person who was away. */
function untold(answer: Answer | undefined, clear: boolean) {
  if (answer?.kind === "partial") return answer.message;
  return answer?.kind === "saved" && !clear ? FIRST_SAVED : undefined;
}

function removeSavedFields(
  current: Words,
  sent: Words,
  saved: Set<string>,
  keepField?: string
) {
  const sentFields = new Map(sent.fields);
  current.fields = current.fields.filter(([name, { value }]) => {
    const sentValue = sentFields.get(name)?.value;
    if (name === keepField || !sentValue || !equal(sentValue, value))
      return true;
    saved.add(name);
    return false;
  });
}

/** Whether the person is in another form of the page, whose focus is theirs. */
export function typingElsewhere(form: HTMLFormElement | null) {
  const other = document.activeElement?.closest("form");
  return Boolean(other && other !== form);
}

/**
 * A saved field whose page shows something else again, such as a colleague's
 * later text, still asks which to use.
 */
function leaveContested(
  saved: Set<string>,
  groups: Map<string, Field[]>,
  conflicts: Map<string, unknown>,
  baseline: Map<string, Values>
) {
  for (const name of saved) {
    const shown = (groups.get(name) ?? []).flatMap(fieldValues);
    if (conflicts.has(name) && !equal(baseline.get(name) ?? [], shown))
      saved.delete(name);
  }
}

const requestOf = (form: HTMLFormElement) =>
  form.querySelector<HTMLInputElement>('input[name="request"]')?.value ?? null;

/** The number of a returned draft that was sent under it. */
const triedNumber = (kept: Words | undefined, returned: boolean) =>
  returned && kept?.tried ? kept.request : null;

/** A number stays sent under also after its form was emptied by hand. */
const wasTried = (
  current: Words | undefined,
  number: string | null,
  sentUnder: string | null
) => Boolean(current?.tried || (number !== null && number === sentUnder));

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
  const opening = form.querySelector<HTMLInputElement>(OPENED);
  const pageOpened = opening?.value;
  const pageVersions = versionsOf(form);
  const privacy = form.querySelector<HTMLInputElement>("[data-draft-privacy]");
  const canKeepPrivacy = () =>
    privacy?.matches(
      'input[type="checkbox"]:enabled[name="private"][value="true"]'
    );
  /** A choice of Private is kept on its own, before any text. */
  const ticked = () => Boolean(privacy?.checked && !privacy.defaultChecked);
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
        unavailable: [...unavailable].map(([name, { label, text }]) => ({
          name,
          label,
          text,
          offered:
            groups.get(name) && currentField(groups.get(name) ?? []).text,
        })),
      }
    : undefined;
  const late = kept?.late;
  if (kept) kept.late = undefined;
  if (kept && !returned && !(canRestore && ticked())) words.delete(key);
  let sentUnder = triedNumber(kept, Boolean(returned));
  // The API counts its day for a repeated send from this time. A number never
  // sent under takes the page's own, so that an old draft can still be sent.
  if (returned && kept?.tried && opening && kept.opened)
    opening.value = kept.opened;

  /** For a form that gets a new request number: the page's own opening time. */
  function ownOpening() {
    if (opening && pageOpened !== undefined) opening.value = pageOpened;
  }

  function discard() {
    if (owner !== writer) return;
    words.delete(key);
    restored.clear();
    conflicts.clear();
    unavailable.clear();
    firstVersions = versionsOf(form);
  }

  /** What a draft carries over; the opening time stays with its number. */
  function carried(nextRequest?: string) {
    const current = words.get(key);
    const number = requestOf(form);
    const tried = !nextRequest && wasTried(current, number, sentUnder);
    if (opening && tried && current?.opened) opening.value = current.opened;
    return { opened: opening?.value, sends: current?.sends, tried };
  }

  function keep(nextRequest?: string) {
    if (owner !== writer) return;
    if (privacy && !canKeepPrivacy()) {
      discard();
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
    if (!(ticked() || [...fields.values()].some(edited))) {
      discard();
      return;
    }
    const request = form.querySelector<HTMLInputElement>(
      'input[type="hidden"][name="request"]'
    );
    words.set(key, {
      fields: [...fields],
      ...carried(nextRequest),
      privacy: privacy?.checked,
      request: nextRequest ?? request?.value ?? null,
      versions: firstVersions,
    });
  }

  function tellPrivateRefusal(
    current: Words,
    clear: boolean,
    savedFields: Set<string>
  ) {
    const notify = listeners.get(key);
    if (notify) {
      if (clear) words.delete(key);
      notify(clear, savedFields, {
        kind: "refused",
        message: PRIVATE_NOTE_REFUSED,
      });
      return;
    }
    // The tick stays for the note written again.
    if (clear) {
      current.fields = [];
    }
    current.late = PRIVATE_NOTE_REFUSED;
  }

  function answerAfterLeaving(
    current: Words,
    sent: Words,
    savedFields: Set<string>,
    answer?: Answer,
    keepField?: string
  ) {
    const privateRefused = answer?.forbidden && sent.privacy;
    const saved = answer?.kind === "saved" || answer?.kind === "partial";
    // With anything changed since the send, a saved answer leaves the whole
    // form, so that no choice goes back to its default under newer text.
    const unchanged = sameWords(current, sent);
    if ((saved && unchanged) || privateRefused)
      removeSavedFields(
        current,
        sent,
        savedFields,
        answer?.kind === "partial" ? keepField : undefined
      );
    const request = renumber(current, answer);
    const clear = Boolean(
      (saved || privateRefused) &&
        !current.fields.some(([, change]) => edited(change))
    );
    if (privateRefused) {
      tellPrivateRefusal(current, clear, savedFields);
      return;
    }
    tell(current, clear, savedFields, answer, request);
  }

  function tell(
    current: Words,
    clear: boolean,
    savedFields: Set<string>,
    answer?: Answer,
    request?: string
  ) {
    const listener = listeners.get(key);
    const unheard = !listener && untold(answer, clear);
    // Nobody to tell: the words wait for the person's return.
    if (unheard) current.late = unheard;
    else if (clear) words.delete(key);
    listener?.(clear, savedFields, answer, request);
  }

  /**
   * Fields that are saved stop being edits. A form that holds a record keeps
   * showing them: the page may have been read before the save.
   */
  function settleSaved(names: Iterable<string>, holds: boolean) {
    for (const name of names) {
      restored.delete(name);
      conflicts.delete(name);
      unavailable.delete(name);
      const fields = groups.get(name) ?? [];
      if (holds) baseline.set(name, fields.flatMap(fieldValues));
      else
        for (const field of fields) fillField(field, baseline.get(name) ?? []);
    }
  }

  return {
    get sendState() {
      const sends = words.get(key)?.sends;
      if ([...(sends?.values() ?? [])].some((send) => send.underWay))
        return "sending";
      return sends?.size ? "unanswered" : undefined;
    },
    begin(keepField?: string): SettleSend | undefined {
      keep();
      const sent = words.get(key);
      if (!sent || owner !== writer) return;
      sent.sends ??= new Map();
      const { sends } = sent;
      const sending = Symbol("form send");
      sends.set(sending, { sent, underWay: true });
      sent.tried = true;
      sentUnder = sent.request;
      return (answer) => {
        const current = words.get(key);
        if (owner !== writer || current?.sends !== sends || !sends.has(sending))
          return;
        settleSends(sends, sending, answer);

        const notify = listeners.get(key);
        const savedFields = new Set<string>();
        if (form.isConnected) {
          notify?.(false, savedFields);
          return;
        }
        answerAfterLeaving(current, sent, savedFields, answer, keepField);
      };
    },
    listen(settled: Listener) {
      const active: typeof settled = (clear, saved, answer, request) => {
        const holds =
          form.dataset.draftHolds !== undefined && answer?.kind !== "refused";
        if (holds && !clear) leaveContested(saved, groups, conflicts, baseline);
        settleSaved(clear ? groups.keys() : saved, holds);
        if (request) ownOpening();
        // The private tick is left as it is.
        if (clear) {
          discard();
          if (ticked()) keep();
        }
        settled(clear, saved, answer, request);
      };
      listeners.set(key, active);
      return () => {
        if (listeners.get(key) === active) listeners.delete(key);
      };
    },
    returned,
    late,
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
    drop: discard,
    ownOpening,
    restart() {
      if (owner !== writer) return;
      discard();
      ownOpening();
      baseline = snapshot(groupFields(form));
    },
    keep(nextRequest?: string) {
      if (nextRequest) ownOpening();
      keep(nextRequest);
    },
  };
}

/** A readable answer settles what the draft says about its send. */
export async function readFormAnswer<
  Answer extends { kind?: string; message?: string },
>(response: Response, settle: SettleSend): Promise<Answer> {
  const { status } = response;
  const refused = status >= 400 && status < 500;
  const answer = (
    status === 401 ? {} : await response.json().catch(() => null)
  ) as Answer | null;
  const kind = answer?.kind;
  if (refused) {
    const message =
      answer?.message ??
      (status === 413 ? "The form is too large." : "The form was refused.");
    settle({ kind: "refused", forbidden: status === 403, message });
    return { ...answer, message } as Answer;
  }
  if (answer?.kind === "unsure") {
    settle();
    return answer;
  }
  if (
    !answer ||
    typeof answer !== "object" ||
    Array.isArray(answer) ||
    (status >= 500 && kind === "failed") ||
    !(kind || answer.message || status === 201)
  ) {
    throw new Error("No form answer");
  }
  const outcome = status === 201 || kind === "ok" ? "saved" : "refused";
  settle({
    kind: kind === "partial" ? "partial" : outcome,
    message: answer.message,
  });
  return answer;
}
