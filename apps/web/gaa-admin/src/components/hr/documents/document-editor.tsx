"use client";

import type { EmployeeDocumentPublic } from "@barrelsgd/api-client";
import { hrPatchDocument, hrUploadDocument } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import type { FormEvent } from "react";
import { useEffect, useId, useRef, useState } from "react";
import {
  documentCategories,
  documentCategory,
  documentError,
} from "@/components/hr/documents/document-fields";
import {
  HR_DOCUMENT_EXTENSIONS,
  hrDocumentFileProblem,
  MAX_HR_DOCUMENT_LABEL,
} from "@/lib/hr-document-limits";

export function DocumentEditor({
  userId,
  organisationId,
  document,
  onSaved,
  onCancel,
}: {
  userId: string;
  organisationId?: string;
  document?: EmployeeDocumentPublic;
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const id = useId();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string } | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const title = value("title");
    if (!title) {
      setError({ message: "Enter a document title." });
      return;
    }
    const issued = value("issued_date");
    const expiry = value("expiry_date");
    if (issued && expiry && expiry < issued) {
      setError({ message: "Expiry must be on or after the issue date." });
      return;
    }
    const metadata = {
      title,
      description: value("description") || null,
      issued_date: issued || null,
      expiry_date: expiry || null,
      issuing_authority: value("issuing_authority") || null,
      reference_number: value("reference_number") || null,
    };
    setBusy(true);
    setError(null);
    try {
      if (document) {
        await hrPatchDocument({
          path: { document_id: document.id },
          body: metadata,
        }).unwrap();
      } else {
        const file = selectedFile;
        const category = documentCategory(value("category"));
        if (!file) {
          setError({ message: "Choose a file to upload." });
          return;
        }
        const problem = hrDocumentFileProblem(file);
        if (problem) {
          setError({ message: problem });
          return;
        }
        if (!category) {
          setError({ message: "Choose a document category." });
          return;
        }
        await hrUploadDocument({
          body: {
            ...metadata,
            category,
            file,
            user_id: userId,
            organisation_id: organisationId,
          },
        }).unwrap();
      }
      await onSaved();
    } catch (failure) {
      setError({ message: documentError(failure) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      aria-label={document ? "Edit document" : "Upload document"}
      className="border-border space-y-4 rounded-lg border p-4"
      onSubmit={submit}
    >
      <h3 className="font-medium">
        {document ? "Edit document details" : "Upload a document"}
      </h3>
      <fieldset className="space-y-4" disabled={busy}>
        <div className="space-y-2">
          <Label htmlFor={`${id}-title`}>Title</Label>
          <Input
            defaultValue={document?.title}
            id={`${id}-title`}
            maxLength={255}
            name="title"
            required
          />
        </div>
        {!document && (
          <>
            <div className="space-y-2">
              <Label htmlFor={`${id}-category`}>Category</Label>
              <select
                className="border-input bg-background w-full rounded-md border p-2 text-sm"
                defaultValue="CERTIFICATION"
                id={`${id}-category`}
                name="category"
              >
                {documentCategories.map((category) => (
                  <option key={category.value} value={category.value}>
                    {category.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <Label htmlFor={`${id}-file`}>File</Label>
              <Input
                accept={HR_DOCUMENT_EXTENSIONS.join(",")}
                aria-describedby={`${id}-file-help`}
                id={`${id}-file`}
                name="file"
                onChange={(event) =>
                  setSelectedFile(event.target.files?.[0] ?? null)
                }
                required
                type="file"
              />
              <p
                className="text-muted-foreground text-sm"
                id={`${id}-file-help`}
              >
                PDF or image (PNG, JPEG, WebP or TIFF), up to{" "}
                {MAX_HR_DOCUMENT_LABEL}. Save a Word or Excel document as PDF
                first. Save a phone photo as JPEG. Upload only personal records;
                confidential case files are not supported here.
              </p>
            </div>
          </>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor={`${id}-issued`}>Issue date</Label>
            <Input
              defaultValue={document?.issued_date ?? ""}
              id={`${id}-issued`}
              name="issued_date"
              type="date"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${id}-expiry`}>Expiry date</Label>
            <Input
              defaultValue={document?.expiry_date ?? ""}
              id={`${id}-expiry`}
              name="expiry_date"
              type="date"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${id}-authority`}>Issuing authority</Label>
            <Input
              defaultValue={document?.issuing_authority ?? ""}
              id={`${id}-authority`}
              maxLength={255}
              name="issuing_authority"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${id}-reference`}>Reference number</Label>
            <Input
              defaultValue={document?.reference_number ?? ""}
              id={`${id}-reference`}
              maxLength={120}
              name="reference_number"
            />
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-description`}>Description</Label>
          <Textarea
            defaultValue={document?.description ?? ""}
            id={`${id}-description`}
            maxLength={2000}
            name="description"
          />
        </div>
        {error && (
          <p
            className="text-destructive text-sm"
            ref={errorRef}
            role="alert"
            tabIndex={-1}
          >
            {error.message}
          </p>
        )}
        <div className="flex gap-2">
          <Button disabled={busy} type="submit">
            {busy ? "Saving…" : "Save document"}
          </Button>
          <Button onClick={onCancel} type="button" variant="outline">
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
