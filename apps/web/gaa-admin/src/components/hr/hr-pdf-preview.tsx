"use client";

import { downloadBlob, PdfPreview } from "@/components/document/pdf-preview";
import { accountHeaders } from "@/lib/api";
import { pdfFilename } from "@/lib/pdf-filename";
import { hrApiErrorMessage } from "./api-error";

/**
 * The answer goes with the error, because `hrApiErrorMessage` reads the reason from it, and
 * `reading` tells it that nothing can have been saved.
 */
function pdfError(
  answer: { data?: unknown; status?: number },
  cause?: unknown
): Error {
  const failure = { ...answer, reading: true };
  return Object.assign(
    new Error(hrApiErrorMessage(failure), { cause }),
    failure
  );
}

export async function fetchHrPdf({
  payload,
  previewPath,
  signedDocumentId,
  signal,
}: {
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
      headers: {
        ...(signedDocumentId ? {} : { "Content-Type": "application/json" }),
        ...accountHeaders(),
      },
      credentials: "same-origin",
      cache: "no-store",
      signal,
    }
  ).catch((caught: unknown) => {
    // An abort is the caller's own doing. Anything else is a reading without an answer.
    if (signal?.aborted) throw caught;
    throw pdfError({}, caught);
  });
  if (!response.ok) {
    const answer: unknown = await response.json().catch(() => null);
    throw pdfError({
      data: answer ?? {
        detail:
          "The PDF could not be rendered. Check the form fields and try again.",
      },
      status: response.status,
    });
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
  payload,
  previewPath,
  ready,
  signedDocumentId,
  title,
}: {
  filename?: string;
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
      fetchHrPdf({ payload: key, previewPath, signedDocumentId, signal }),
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
