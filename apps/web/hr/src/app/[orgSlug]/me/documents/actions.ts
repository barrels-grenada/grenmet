"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { UPLOAD_FILE_LIMIT_BYTES } from "@/lib/body-limit";
import type { DocumentFormState, DocumentValues } from "@/lib/document-shared";
import {
  AUTHORITY_MAX,
  DESCRIPTION_MAX,
  documentsPath,
  FILE_TOO_LARGE,
  pickCategory,
  REFERENCE_MAX,
  TITLE_MAX,
} from "@/lib/document-shared";
import { isDay } from "@/lib/grenada-week";
import {
  archiveDocument,
  loadDocument,
  updateDocument,
  uploadDocument,
} from "@/lib/hr-documents";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { isUuid } from "@/lib/page-query";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change documents in this organisation.";
const NOT_FOUND = "This document is not in this list any more.";
const NOT_CHECKED = "We could not check this document just now. Try again.";
const MAYBE_SAVED =
  "We could not tell whether the document was saved. Look for it in the list before you try again, so that it is not there twice.";

function readValues(data: FormData): DocumentValues {
  return {
    category: formText(data, "category"),
    description: formText(data, "description"),
    expiryDate: formText(data, "expiry_date"),
    issuedDate: formText(data, "issued_date"),
    issuingAuthority: formText(data, "issuing_authority"),
    referenceNumber: formText(data, "reference_number"),
    title: formText(data, "title"),
  };
}

function problemWith(values: DocumentValues): string | null {
  if (!values.title) {
    return "Give the document a title.";
  }
  if (
    values.title.length > TITLE_MAX ||
    values.description.length > DESCRIPTION_MAX ||
    values.issuingAuthority.length > AUTHORITY_MAX ||
    values.referenceNumber.length > REFERENCE_MAX
  ) {
    return "One of the fields is too long.";
  }
  if (
    [values.issuedDate, values.expiryDate].some((day) => day && !isDay(day))
  ) {
    return "Check the dates.";
  }
  return values.issuedDate &&
    values.expiryDate &&
    values.expiryDate < values.issuedDate
    ? "The document expires before it was issued. Check both dates."
    : null;
}

type Subject =
  | {
      ok: true;
      accessToken: string;
      organisationId: string;
      /** The list the form came from. */
      path: string;
      userId: string;
    }
  | { ok: false; state: SetupFormState };

/** Whose documents the form is about: `user_id` for somebody else's, or nothing for one's own. */
async function openSubject(data: FormData): Promise<Subject> {
  const orgSlug = formText(data, "org_slug");
  const other = formText(data, "user_id") || null;
  if (other !== null && !isUuid(other)) {
    return { ok: false, state: refused(NO_ACCESS) };
  }
  const opened = await openAction(
    orgSlug,
    documentsPath("", other).slice(2),
    data,
    NO_ACCESS
  );
  return opened.ok
    ? {
        accessToken: opened.accessToken,
        ok: true,
        organisationId: opened.organisation.id,
        path: documentsPath(opened.organisation.slug, other),
        userId: other ?? opened.userId,
      }
    : opened;
}

/**
 * The document that the form names, when it is this person's in this organisation. The
 * API decides in the document's own organisation, so an id from another one would
 * otherwise be changed there.
 */
async function openDocument(
  data: FormData
): Promise<
  | { ok: true; documentId: string; subject: Extract<Subject, { ok: true }> }
  | { ok: false; state: SetupFormState }
> {
  const subject = await openSubject(data);
  if (!subject.ok) {
    return subject;
  }
  const documentId = formText(data, "document_id");
  if (!isUuid(documentId)) {
    return { ok: false, state: refused(NOT_FOUND) };
  }
  const load = await loadDocument(subject.accessToken, documentId);
  if (!load.ok && load.reason === "unavailable") {
    return { ok: false, state: refused(NOT_CHECKED) };
  }
  return load.ok &&
    load.value.organisation_id === subject.organisationId &&
    load.value.user_id === subject.userId
    ? { documentId, ok: true, subject }
    : { ok: false, state: refused(NOT_FOUND) };
}

function backTo(path: string, done: "archived" | "saved" | "uploaded"): never {
  revalidatePath(path);
  redirect(`${path}?done=${done}` as Route);
}

/** Upload one document. On success the list opens, so a refresh cannot send it twice. */
export async function uploadDocumentAction(
  _previous: DocumentFormState,
  data: FormData
): Promise<DocumentFormState> {
  const values = readValues(data);
  const refuse = (message: string) => ({ ...refused(message), values });
  const subject = await openSubject(data);
  if (!subject.ok) {
    return { ...subject.state, values };
  }
  const file = data.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return refuse("Choose the file, a PDF or a picture.");
  }
  if (file.size > UPLOAD_FILE_LIMIT_BYTES) {
    return refuse(FILE_TOO_LARGE);
  }
  const category = pickCategory(values.category);
  if (!category) {
    return refuse("Choose what kind of document it is.");
  }
  const problem = problemWith(values);
  if (problem) {
    return refuse(problem);
  }
  const body = new FormData();
  body.set("file", file);
  body.set("user_id", subject.userId);
  body.set("organisation_id", subject.organisationId);
  body.set("category", category);
  body.set("title", values.title);
  const optional = {
    description: values.description,
    expiry_date: values.expiryDate,
    issued_date: values.issuedDate,
    issuing_authority: values.issuingAuthority,
    reference_number: values.referenceNumber,
  };
  for (const [name, value] of Object.entries(optional)) {
    if (value) {
      body.set(name, value);
    }
  }
  const outcome = await uploadDocument(subject.accessToken, body);
  if (!outcome.ok) {
    if (outcome.reason !== "unavailable") {
      return refuse(writeFailureMessage(outcome, "document"));
    }
    // After a timeout the API may have stored it already.
    return refuse(outcome.status === 413 ? FILE_TOO_LARGE : MAYBE_SAVED);
  }
  return backTo(subject.path, "uploaded");
}

/** Correct what is written about a document. The file and its kind stay. */
export async function updateDocumentAction(
  _previous: DocumentFormState,
  data: FormData
): Promise<DocumentFormState> {
  const values = readValues(data);
  const opened = await openDocument(data);
  if (!opened.ok) {
    return { ...opened.state, values };
  }
  const problem = problemWith(values);
  if (problem) {
    return { ...refused(problem), values };
  }
  const outcome = await updateDocument(
    opened.subject.accessToken,
    opened.documentId,
    {
      description: values.description || null,
      expiry_date: values.expiryDate || null,
      issued_date: values.issuedDate || null,
      issuing_authority: values.issuingAuthority || null,
      reference_number: values.referenceNumber || null,
      title: values.title,
    }
  );
  if (!outcome.ok) {
    return { ...refused(writeFailureMessage(outcome, "document")), values };
  }
  return backTo(opened.subject.path, "saved");
}

/** Take a document off the list. The API keeps the document and its file. */
export async function archiveDocumentAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openDocument(data);
  if (!opened.ok) {
    return opened.state;
  }
  if (data.get("confirmed") !== "on") {
    return refused("Tick the box first.");
  }
  const outcome = await archiveDocument(
    opened.subject.accessToken,
    opened.documentId
  );
  if (!outcome.ok) {
    return refused(writeFailureMessage(outcome, "document"));
  }
  return backTo(opened.subject.path, "archived");
}
