import type { DocumentCategory } from "@barrelsgd/api-client";
import type { ExpiryState } from "@/lib/parking-expiry";
import type { SetupFormState } from "@/lib/setup-form-state";

/** The kinds of document the API takes and shows. */
export const DOCUMENT_CATEGORIES = [
  { label: "Contract", value: "CONTRACT" },
  { label: "Identification", value: "IDENTIFICATION" },
  { label: "Certificate", value: "CERTIFICATION" },
  { label: "Licence", value: "LICENCE" },
  { label: "Qualification", value: "QUALIFICATION" },
  { label: "Signed form", value: "SIGNED_FORM" },
] as const satisfies { label: string; value: DocumentCategory }[];

export function pickCategory(
  value: string | undefined
): DocumentCategory | undefined {
  return DOCUMENT_CATEGORIES.find((item) => item.value === value)?.value;
}

export const EXPIRY_LABELS: Record<ExpiryState, string> = {
  expired: "Expired",
  soon: "Expires within 30 days",
  current: "Current",
  undated: "No expiry date",
};

export function pickExpiry(value: string | undefined): ExpiryState | undefined {
  return value !== undefined && Object.hasOwn(EXPIRY_LABELS, value)
    ? (value as ExpiryState)
    : undefined;
}

export const DOCUMENT_PAGE_SIZE = 20;

export const TITLE_MAX = 255;
export const DESCRIPTION_MAX = 2000;
export const AUTHORITY_MAX = 255;
export const REFERENCE_MAX = 120;

export const FILE_TOO_LARGE =
  "The file is larger than 8 MB. Choose a smaller one.";

/** What was typed, given back so that a page without scripts keeps it. */
export interface DocumentValues {
  category: string;
  description: string;
  expiryDate: string;
  issuedDate: string;
  issuingAuthority: string;
  referenceNumber: string;
  title: string;
}

export interface DocumentFormState extends SetupFormState {
  values?: DocumentValues;
}

/** Where the documents of one person are: their own, or somebody else's for HR. */
export function documentsPath(orgSlug: string, userId: string | null): string {
  return userId
    ? `/${orgSlug}/documents/${userId}`
    : `/${orgSlug}/me/documents`;
}
