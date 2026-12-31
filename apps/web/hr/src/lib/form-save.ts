import "server-only";

import type { RequestStatus } from "@barrelsgd/api-client";
import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { canChangeForm } from "@/lib/filed-form-shared";
import type { HrLoad } from "@/lib/hr-load";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { parseCoApprovers } from "@/lib/leave-request-state";
import { formText, refused } from "@/lib/organisation-action";
import { isUuid } from "@/lib/page-query";
import type { SavedDraft, SetupFormState } from "@/lib/setup-form-state";
import { STAYS_FIELD } from "@/lib/setup-form-state";

/** What the messages call the form: "application", and with its article "an application". */
export interface FormWords {
  a: string;
  /** Where the person finds their own forms of this kind. */
  list: string;
  noun: string;
}

export interface Signed {
  coApprovers: string[];
  version: string;
}

type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

/**
 * The saved signature that the person agreed to put on the form, and who they named to
 * approve it first. The API checks the version, the people and everything else.
 */
export function readSigning(
  data: FormData,
  userId: string,
  { a, noun }: FormWords
): Checked<Signed> {
  const version = formText(data, "signature_version");
  if (!version) {
    return {
      message: `Save your signature before you send ${a}.`,
      ok: false,
    };
  }
  if (!isUuid(version) || data.get("sign_consent") !== "on") {
    return {
      message: `Tick the box to sign this ${noun} with your signature.`,
      ok: false,
    };
  }
  const people = parseCoApprovers(
    data
      .getAll("co_approver_user_ids")
      .filter((value): value is string => typeof value === "string"),
    userId
  );
  return people.ok
    ? { ok: true, value: { coApprovers: people.userIds, version } }
    : people;
}

/** The person's own department here, read again now, never taken from the form. */
export async function ownDepartment(
  accessToken: string,
  organisationId: string,
  { noun }: FormWords
): Promise<Checked<string>> {
  const load = await loadMyEmployment(accessToken, organisationId);
  if (!load.ok && load.reason === "unavailable") {
    return {
      message: `We could not save your ${noun} just now. Try again.`,
      ok: false,
    };
  }
  const departmentId = load.ok && load.employment.department_id;
  return departmentId
    ? { ok: true, value: departmentId }
    : {
        message:
          "Your employment record has no department in this organisation yet. Ask HR to add one.",
        ok: false,
      };
}

/** What a form sends when it is made, or with `as_draft` only kept. */
interface Sendable {
  as_draft?: boolean;
  co_approver_user_ids?: string[];
  signature_version?: string | null;
}

/** The three writes of one kind of form. A change writes the whole form. */
export interface FormWrites<Body> {
  create: (body: Body & Sendable) => Promise<WriteOutcome<SavedDraft>>;
  submit: (body: {
    co_approver_user_ids: string[];
    signature_version: string;
  }) => Promise<WriteOutcome<unknown>>;
  update: (body: Body & Sendable) => Promise<WriteOutcome<SavedDraft>>;
}

/** What was saved, also when it was not sent, and why it failed. */
interface FormOutcome {
  failure: string | null;
  saved?: SavedDraft;
}

/**
 * Keeps a form as a draft, or with `signed` signs and sends it. A new one that is sent goes in one call, so that one that is refused is not
 * left behind as a draft.
 */
export async function saveForm<Body extends object>({
  body,
  exists,
  signed,
  words,
  writes,
}: {
  body: Body;
  exists: boolean;
  signed: Signed | null;
  words: FormWords;
  writes: FormWrites<Body>;
}): Promise<FormOutcome> {
  const { list, noun } = words;
  const signing = signed && {
    co_approver_user_ids: signed.coApprovers,
    signature_version: signed.version,
  };
  if (!exists) {
    const made = await writes.create({
      ...body,
      as_draft: !signing,
      ...signing,
    });
    if (made.ok) {
      return { failure: null, saved: made.value };
    }
    const failure =
      made.reason === "unavailable"
        ? `We could not tell whether your ${noun} was saved. Look for it under ${list} before you try again, so that it is not there twice.`
        : writeFailureMessage(made, noun);
    return { failure };
  }
  const saved = await writes.update({ ...body, as_draft: true });
  if (!saved.ok) {
    return { failure: writeFailureMessage(saved, noun) };
  }
  if (!signing) {
    return { failure: null, saved: saved.value };
  }
  const sent = await writes.submit(signing);
  if (sent.ok) {
    return { failure: null };
  }
  const failure =
    sent.reason === "unavailable"
      ? `Your changes are saved, but we could not tell whether the ${noun} was sent. Open ${list} to see it.`
      : `Your changes are saved, but the ${noun} was not sent. ${writeFailureMessage(sent, noun)}`;
  return { failure, saved: saved.value };
}

/**
 * The answer after `saveForm`. A sent form goes to the list at `path`. So does a draft,
 * unless the form can stay open on it: leaving would drop what was typed while it was
 * saving.
 */
export function answerSaved(
  { failure, saved }: FormOutcome,
  { data, path, words }: { data: FormData; path: string; words: FormWords }
): SetupFormState {
  // Also after a refusal: the change may be saved although it was not sent.
  revalidatePath(path, "layout");
  const draft = saved && { id: saved.id, updated_at: saved.updated_at };
  if (failure) {
    return { ...refused(failure), draft };
  }
  const sending = data.get("intent") !== "draft";
  if (!sending && data.get(STAYS_FIELD) === "yes") {
    return {
      draft,
      message: `Saved as a draft. It is under ${words.list}.`,
      status: "done",
    };
  }
  return redirect(`${path}?done=${sending ? "sent" : "draft"}` as Route);
}

/** What is read of a saved form before it is changed. */
interface Changeable {
  department_id: string;
  status: RequestStatus;
  updated_at: string;
}

/**
 * The saved form that a form changes, read again now: null for a new one, or the message
 * why it cannot be changed. The hidden `shown_at` is the last change the page showed, so
 * that an old tab does not write over a newer one. `author` reads who wrote it.
 */
export async function formToChange<T extends Changeable>({
  author,
  data,
  departmentId,
  find,
  userId,
  words,
}: {
  author: (form: T) => string;
  data: FormData;
  /** The person's own department now: a form of an earlier one cannot be sent. */
  departmentId: string;
  find: (id: string) => Promise<HrLoad<T | null>>;
  userId: string;
  words: FormWords;
}): Promise<Checked<T | null>> {
  const { list, noun } = words;
  const id = formText(data, "form_id");
  if (!id) {
    return { ok: true, value: null };
  }
  const load = isUuid(id) ? await find(id) : null;
  if (load && !load.ok && load.reason === "unavailable") {
    return {
      message: `We could not save your ${noun} just now. Try again.`,
      ok: false,
    };
  }
  const form = load?.ok ? load.value : null;
  if (
    !(form && canChangeForm(form.status)) ||
    author(form) !== userId ||
    form.updated_at !== formText(data, "shown_at")
  ) {
    return {
      message: `This ${noun} was changed or sent since this page was opened. Open ${list} to see it.`,
      ok: false,
    };
  }
  return form.department_id === departmentId
    ? { ok: true, value: form }
    : {
        message: `This ${noun} belongs to a department you no longer work in, so it cannot be sent from here. Write a new one.`,
        ok: false,
      };
}
