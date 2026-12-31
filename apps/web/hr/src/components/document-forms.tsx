"use client";

import type { EmployeeDocumentPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import {
  archiveDocumentAction,
  updateDocumentAction,
  uploadDocumentAction,
} from "@/app/[orgSlug]/me/documents/actions";
import { AccountForm } from "@/components/account-form";
import {
  CheckboxField,
  HiddenFields,
  SELECT_CLASS,
  SetupMessage,
} from "@/components/setup-field";
import { UPLOAD_FILE_LIMIT_BYTES } from "@/lib/body-limit";
import type { DocumentFormState, DocumentValues } from "@/lib/document-shared";
import {
  AUTHORITY_MAX,
  DESCRIPTION_MAX,
  DOCUMENT_CATEGORIES,
  FILE_TOO_LARGE,
  REFERENCE_MAX,
  TITLE_MAX,
} from "@/lib/document-shared";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm } from "@/lib/use-kept-form";

const IDLE: DocumentFormState = { message: "", status: "idle" };

interface SubjectProps {
  orgSlug: string;
  /** Somebody else's documents; null for the person's own. */
  userId: string | null;
}

function SaveButton({
  children,
  pending,
  variant,
}: {
  children: ReactNode;
  pending: boolean;
  variant?: "outline";
}) {
  return (
    <Button
      className="min-h-11 w-fit aria-disabled:opacity-50"
      disabled={pending}
      focusableWhenDisabled
      type="submit"
      variant={variant}
    >
      {children}
    </Button>
  );
}

function Details({ id, values }: { id: string; values?: DocumentValues }) {
  return (
    <>
      <label className="space-y-1" htmlFor={`${id}-title`}>
        <span>Title</span>
        <Input
          className="min-h-11"
          defaultValue={values?.title}
          id={`${id}-title`}
          maxLength={TITLE_MAX}
          name="title"
          required
        />
      </label>
      <label className="space-y-1" htmlFor={`${id}-issued`}>
        <span>Issued on (optional)</span>
        <Input
          className="min-h-11"
          defaultValue={values?.issuedDate}
          id={`${id}-issued`}
          name="issued_date"
          type="date"
        />
      </label>
      <label className="space-y-1" htmlFor={`${id}-expiry`}>
        <span>Expires on (optional)</span>
        <Input
          className="min-h-11"
          defaultValue={values?.expiryDate}
          id={`${id}-expiry`}
          name="expiry_date"
          type="date"
        />
      </label>
      <label className="space-y-1" htmlFor={`${id}-authority`}>
        <span>Issued by (optional)</span>
        <Input
          className="min-h-11"
          defaultValue={values?.issuingAuthority}
          id={`${id}-authority`}
          maxLength={AUTHORITY_MAX}
          name="issuing_authority"
        />
      </label>
      <label className="space-y-1" htmlFor={`${id}-reference`}>
        <span>Reference number (optional)</span>
        <Input
          className="min-h-11"
          defaultValue={values?.referenceNumber}
          id={`${id}-reference`}
          maxLength={REFERENCE_MAX}
          name="reference_number"
        />
      </label>
      <label className="space-y-1" htmlFor={`${id}-description`}>
        <span>Description (optional)</span>
        <Textarea
          defaultValue={values?.description}
          id={`${id}-description`}
          maxLength={DESCRIPTION_MAX}
          name="description"
        />
      </label>
    </>
  );
}

export function UploadDocumentForm({ orgSlug, userId }: SubjectProps) {
  const id = useId();
  const { form, pending, state } = useKeptForm(uploadDocumentAction, IDLE);
  const [tooLarge, setTooLarge] = useState(false);
  return (
    <AccountForm
      {...form}
      aria-label="Upload a document"
      className="grid max-w-md gap-5 text-sm"
      onSubmit={(event) => {
        const input = event.currentTarget.elements.namedItem("file");
        const file = input instanceof HTMLInputElement && input.files?.[0];
        const over =
          Boolean(file) && (file as File).size > UPLOAD_FILE_LIMIT_BYTES;
        setTooLarge(over);
        if (over) {
          event.preventDefault();
        } else {
          form.onSubmit(event);
        }
      }}
      state={state}
    >
      <HiddenFields values={{ org_slug: orgSlug, user_id: userId ?? "" }} />
      <label className="space-y-1" htmlFor={`${id}-file`}>
        <span>File (PDF, PNG, JPEG, WebP or TIFF, up to 8 MB)</span>
        <Input
          accept="application/pdf,image/png,image/jpeg,image/webp,image/tiff"
          className="min-h-11"
          id={`${id}-file`}
          name="file"
          onChange={() => setTooLarge(false)}
          required
          type="file"
        />
      </label>
      <label className="space-y-1" htmlFor={`${id}-category`}>
        <span>Kind of document</span>
        <select
          className={SELECT_CLASS}
          defaultValue={state.values?.category ?? ""}
          id={`${id}-category`}
          name="category"
          required
        >
          <option value="">Choose one</option>
          {DOCUMENT_CATEGORIES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <span className="text-muted-foreground block">
          The kind decides who can see the document. It cannot be changed later.
        </span>
      </label>
      <Details id={id} values={state.values} />
      <SaveButton pending={pending}>Upload</SaveButton>
      <SetupMessage
        state={tooLarge ? { message: FILE_TOO_LARGE, status: "error" } : state}
      />
    </AccountForm>
  );
}

export function EditDocumentForm({
  document,
  orgSlug,
  userId,
}: SubjectProps & { document: EmployeeDocumentPublic }) {
  const id = useId();
  const { form, pending, state } = useKeptForm(updateDocumentAction, IDLE);
  const values = state.values ?? {
    category: document.category,
    description: document.description ?? "",
    expiryDate: document.expiry_date ?? "",
    issuedDate: document.issued_date ?? "",
    issuingAuthority: document.issuing_authority ?? "",
    referenceNumber: document.reference_number ?? "",
    title: document.title,
  };
  return (
    <AccountForm
      {...form}
      aria-label="Correct the details"
      className="grid max-w-md gap-5 text-sm"
      state={state}
    >
      <HiddenFields
        values={{
          document_id: document.id,
          org_slug: orgSlug,
          user_id: userId ?? "",
        }}
      />
      <Details id={id} values={values} />
      <SaveButton pending={pending}>Save</SaveButton>
      <SetupMessage state={state} />
    </AccountForm>
  );
}

export function ArchiveDocumentForm({
  documentId,
  orgSlug,
  userId,
}: SubjectProps & { documentId: string }) {
  const id = useId();
  const { form, pending, state } = useKeptForm(
    archiveDocumentAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm
      {...form}
      aria-label="Archive this document"
      className="grid max-w-md gap-3 text-sm"
      state={state}
    >
      <HiddenFields
        values={{
          document_id: documentId,
          org_slug: orgSlug,
          user_id: userId ?? "",
        }}
      />
      <CheckboxField id={`${id}-confirmed`} name="confirmed">
        Yes, take it off the list. This cannot be undone here.
      </CheckboxField>
      <SaveButton pending={pending} variant="outline">
        Archive
      </SaveButton>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
