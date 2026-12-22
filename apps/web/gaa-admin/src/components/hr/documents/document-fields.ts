import type { DocumentCategory } from "@barrelsgd/api-client";
import { HR_DOCUMENT_TOO_LARGE_MESSAGE } from "@/lib/hr-document-limits";

export const documentCategories = [
  { value: "CONTRACT", label: "Contract" },
  { value: "IDENTIFICATION", label: "Identification" },
  { value: "CERTIFICATION", label: "Certificate" },
  { value: "LICENCE", label: "Licence" },
  { value: "QUALIFICATION", label: "Qualification" },
  { value: "SIGNED_FORM", label: "Signed form" },
] satisfies { value: DocumentCategory; label: string }[];

export function documentCategory(value: string): DocumentCategory | undefined {
  return documentCategories.find((category) => category.value === value)?.value;
}

export function expiryLabel(expiry: string | null | undefined, today: string) {
  if (!expiry) return "No expiry date";
  if (expiry < today) return `Expired ${expiry}`;
  if (expiry === today) return "Expires today";
  return `Expires ${expiry}`;
}

/** Request-too-large answers: the proxy route, Cloudflare or the API. */
const PAYLOAD_TOO_LARGE = 413;

function statusOf(error: object): number | undefined {
  return "status" in error && typeof error.status === "number"
    ? error.status
    : undefined;
}

/** The API's own reason: `{ detail }` on the error, or on its response `data`. */
function detailOf(error: object): string | undefined {
  if ("detail" in error && typeof error.detail === "string") {
    return error.detail;
  }
  const data = "data" in error ? error.data : undefined;
  if (
    data &&
    typeof data === "object" &&
    "detail" in data &&
    typeof data.detail === "string"
  ) {
    return data.detail;
  }
  return undefined;
}

/**
 * A message for a failed save. A file over the limit always says what the limit
 * is: a 413 from the proxy, the edge or the API gets the same words as the
 * check made before sending (HR_DOCUMENT_TOO_LARGE_MESSAGE).
 */
export function documentError(error: unknown): string {
  if (error && typeof error === "object") {
    if (statusOf(error) === PAYLOAD_TOO_LARGE) {
      return HR_DOCUMENT_TOO_LARGE_MESSAGE;
    }
    const detail = detailOf(error);
    if (detail) {
      return detail;
    }
  }
  return "Unable to save the document. Check your access and file details, then try again.";
}
