"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { READ_SIGN_FILE_LIMIT_BYTES } from "@/lib/body-limit";
import { formText } from "@/lib/form-text";
import {
  loadReadSignDocument,
  publishReadSign,
  remindReadSign,
  withdrawReadSign,
} from "@/lib/hr-read-sign";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { isUuid } from "@/lib/page-query";
import { requirePageSession } from "@/lib/page-session";
import type { PublishState } from "@/lib/read-sign-state";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot do this in this organisation.";
const MAYBE_SENT =
  "We could not tell whether the document was put out. Look for it under All documents to sign before you try again, so that nobody is asked twice.";
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

type Opened =
  | { ok: false; refusal: string }
  | {
      accessToken: string;
      ok: true;
      organisation: { id: string; slug: string };
    };

async function openOrganisation(
  orgSlug: string,
  data: FormData
): Promise<Opened> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/read-and-sign`,
    data
  );
  if (refusal) {
    return { ok: false, refusal };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  return access.state === "granted"
    ? {
        accessToken: session.accessToken,
        ok: true,
        organisation: access.organisation,
      }
    : { ok: false, refusal: NO_ACCESS };
}

const DOCUMENT_GONE = "We could not find this document in this organisation.";
const NOT_CHECKED = "We could not check this document just now. Try again.";

/**
 * Why `documentId` cannot be changed from this organisation's page, or null.
 * The API decides in the document's own organisation, so an id from another
 * organisation of the same person would otherwise be changed there.
 */
async function problemWithDocument(
  open: { accessToken: string; organisation: { id: string } },
  documentId: string
): Promise<string | null> {
  const load = await loadReadSignDocument(open.accessToken, documentId);
  if (load.ok) {
    return load.value.organisation_id === open.organisation.id
      ? null
      : DOCUMENT_GONE;
  }
  return load.reason === "not-granted" ? DOCUMENT_GONE : NOT_CHECKED;
}

function problemWith(
  values: PublishState["values"],
  file: FormDataEntryValue | null,
  isNew: boolean
): string | null {
  if (isNew && !values.title) {
    return "Give the document a title.";
  }
  if (!(file instanceof File) || file.size === 0) {
    return "Choose the file, a PDF or a picture.";
  }
  if (file.size > READ_SIGN_FILE_LIMIT_BYTES) {
    return "The file is larger than 8 MB. Choose a smaller one.";
  }
  if (!DATE.test(values.dueOn)) {
    return "Choose the date to confirm by.";
  }
  if (values.everyone && values.departments.length > 0) {
    return "You ticked everybody and also departments. Choose one of the two.";
  }
  if (!values.everyone && values.departments.length === 0) {
    return "Choose who must read it.";
  }
  return null;
}

/**
 * Put out a document, or a new version when `document_id` is set. On success
 * the page of the document opens, so a refresh cannot send it twice.
 */
export async function publishReadSignAction(
  _previous: PublishState,
  data: FormData
): Promise<PublishState> {
  const orgSlug = formText(data, "org_slug");
  const documentId = formText(data, "document_id") || null;
  const values: PublishState["values"] = {
    departments: data
      .getAll("department_ids")
      .filter((id): id is string => typeof id === "string"),
    dueOn: formText(data, "due_on"),
    everyone: data.get("everyone") === "on",
    note: formText(data, "change_note"),
    title: formText(data, "title"),
  };
  const refuse = (message: string): PublishState => ({
    message,
    status: "error",
    values,
  });
  const open = await openOrganisation(orgSlug, data);
  if (!open.ok) {
    return refuse(open.refusal);
  }
  if (documentId !== null && !isUuid(documentId)) {
    return refuse(NO_ACCESS);
  }
  const file = data.get("file");
  const problem = problemWith(values, file, documentId === null);
  if (problem) {
    return refuse(problem);
  }
  const foreign =
    documentId === null ? null : await problemWithDocument(open, documentId);
  if (foreign) {
    return refuse(foreign);
  }
  const body = new FormData();
  body.set("file", file as File);
  body.set("due_on", values.dueOn);
  body.set("everyone", String(values.everyone));
  if (!values.everyone) {
    for (const id of values.departments) {
      body.append("department_ids", id);
    }
  }
  if (values.note) {
    body.set("change_note", values.note);
  }
  if (documentId === null) {
    body.set("organisation_id", open.organisation.id);
    body.set("title", values.title);
  }
  const outcome = await publishReadSign(
    open.accessToken,
    body,
    documentId ?? undefined
  );
  if (!outcome.ok) {
    // After a timeout the API may have saved it and told everybody already.
    return refuse(
      outcome.reason === "unavailable"
        ? MAYBE_SENT
        : writeFailureMessage(outcome, "document")
    );
  }
  revalidatePath(`/${orgSlug}/read-and-sign`, "layout");
  redirect(`/${open.organisation.slug}/read-and-sign/${outcome.value.id}`);
}

export async function remindReadSignAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const orgSlug = formText(data, "org_slug");
  const documentId = formText(data, "document_id");
  const open = await openOrganisation(orgSlug, data);
  if (!open.ok) {
    return { status: "error", message: open.refusal };
  }
  if (!isUuid(documentId)) {
    return { status: "error", message: NO_ACCESS };
  }
  const foreign = await problemWithDocument(open, documentId);
  if (foreign) {
    return { status: "error", message: foreign };
  }
  const outcome = await remindReadSign(open.accessToken, documentId);
  if (!outcome.ok) {
    return {
      status: "error",
      message: writeFailureMessage(outcome, "reminder"),
    };
  }
  const { reminded, waiting } = outcome.value;
  if (reminded === 0) {
    return {
      status: "done",
      message:
        waiting === 0
          ? "Everybody you can remind has confirmed it."
          : "No reminder was sent. A person gets one at most every 20 hours, and none when HR has switched this message off.",
    };
  }
  return {
    status: "done",
    message: `${reminded} ${reminded === 1 ? "person was" : "people were"} reminded.`,
  };
}

export async function withdrawReadSignAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const orgSlug = formText(data, "org_slug");
  const documentId = formText(data, "document_id");
  const open = await openOrganisation(orgSlug, data);
  if (!open.ok) {
    return { status: "error", message: open.refusal };
  }
  if (!isUuid(documentId)) {
    return { status: "error", message: NO_ACCESS };
  }
  if (data.get("sure") !== "on") {
    return {
      status: "error",
      message: "Tick the box to say that you want to withdraw it.",
    };
  }
  const foreign = await problemWithDocument(open, documentId);
  if (foreign) {
    return { status: "error", message: foreign };
  }
  const outcome = await withdrawReadSign(open.accessToken, documentId);
  if (!outcome.ok) {
    return {
      status: "error",
      message: writeFailureMessage(outcome, "document"),
    };
  }
  revalidatePath(`/${orgSlug}/read-and-sign`, "layout");
  return { status: "done", message: "Withdrawn. Nobody is asked any more." };
}
