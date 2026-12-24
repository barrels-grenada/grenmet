"use client";

import type { FieldLabels } from "@barrelsgd/ui/lib/field-label";
import { downloadBlob, PdfPreview } from "@/components/document/pdf-preview";
import { pdfFilename } from "@/lib/pdf-filename";
import { hrApiErrorMessage } from "./api-error";

/**
 * The answer goes with the error, because `hrApiErrorMessage` reads the reason from it, and
 * `reading` tells it that nothing can have been saved.
 */
function pdfError(
  answer: { data?: unknown; status?: number },
  { cause, labels }: { cause?: unknown; labels?: FieldLabels } = {}
): Error {
  const failure = { ...answer, reading: true };
  return Object.assign(
    new Error(hrApiErrorMessage(failure, { labels }), { cause }),
    failure
  );
}

export async function fetchHrPdf({
  labels,
  payload,
  previewPath,
  signedDocumentId,
  signal,
}: {
  labels?: FieldLabels;
  payload: string;
  previewPath: string;
  signedDocumentId?: string | null;
  signal?: AbortSignal;
}): Promise<Blob> {
  const response = await fetch(
    signedDocumentId
      ? `/api/v1/hr/signed-documents/${signedDocumentId}/pdf`
      : previewPath,
    {
      method: signedDocumentId ? "GET" : "POST",
      body: signedDocumentId ? undefined : payload,
      headers: signedDocumentId
        ? undefined
        : { "Content-Type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      signal,
    }
  ).catch((caught: unknown) => {
    // An abort is the caller's own doing. Anything else is a reading without an answer.
    if (signal?.aborted) throw caught;
    throw pdfError({}, { cause: caught });
  });
  if (!response.ok) {
    const answer: unknown = await response.json().catch(() => null);
    throw pdfError(
      {
        data: answer ?? {
          detail:
            "The PDF could not be rendered. Check the form fields and try again.",
        },
        status: response.status,
      },
      { labels }
    );
  }
  if (!response.headers.get("content-type")?.startsWith("application/pdf")) {
    throw pdfError({
      data: { detail: "The server returned an invalid PDF response." },
      status: response.status,
    });
  }
  return response.blob();
}

/** Download the Python-rendered document rather than printing the editor page. */
export async function downloadHrPdf({
  payload,
  previewPath,
  signedDocumentId,
  filename,
}: {
  payload: Record<string, unknown>;
  previewPath: string;
  signedDocumentId?: string | null;
  filename: string;
}) {
  downloadBlob(
    await fetchHrPdf({
      payload: JSON.stringify(payload),
      previewPath,
      signedDocumentId,
    }),
    filename
  );
}

/**
 * The shared PDF preview wired to the FastAPI PDF renderer. A draft
 * renders only when the user selects Preview; a signed copy renders on its own.
 */
export function HrPdfPreview({
  filename,
  labels,
  payload,
  previewPath,
  ready,
  signedDocumentId,
  title,
}: {
  filename?: string;
  /** The form's own names of its fields, for a refusal. */
  labels?: FieldLabels;
  payload: Record<string, unknown>;
  previewPath: string;
  ready: boolean;
  signedDocumentId?: string | null;
  title: string;
}) {
  // The payload object is recreated by form subscriptions; its JSON key changes
  // only when the entered values change.
  const key = JSON.stringify(payload);
  const pdf = {
    filename: filename ?? pdfFilename([title]),
    render: (signal: AbortSignal) =>
      fetchHrPdf({
        labels,
        payload: key,
        previewPath,
        signedDocumentId,
        signal,
      }),
  };
  return (
    <PdfPreview
      autoRender={Boolean(signedDocumentId)}
      description={
        signedDocumentId
          ? "Signed document"
          : "Draft preview. Save or submit to keep a copy."
      }
      emptyHint="Enter the required fields to enable the preview."
      errorArea="hr-pdf-preview"
      inputKey={signedDocumentId ?? key}
      pdf={pdf}
      ready={ready || Boolean(signedDocumentId)}
      title={`${title} preview`}
    />
  );
}
