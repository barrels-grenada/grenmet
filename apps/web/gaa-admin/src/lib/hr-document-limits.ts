/**
 * Size limit for HR document uploads, in one place so the browser check and the
 * error message cannot drift from the API's limit.
 */

const MIB = 1024 * 1024;

/**
 * The largest document the API stores: `MAX_DOCUMENT_BYTES` in
 * apps/api/fastapi/src/hr/documents/service.py. A test reads that file and fails
 * when the two numbers differ.
 */
export const MAX_HR_DOCUMENT_BYTES = 25 * MIB;

/**
 * The limit shown to people. Whole MB, matching the API's own message
 * ("A document may be at most 25 MB").
 */
export const MAX_HR_DOCUMENT_LABEL = `${MAX_HR_DOCUMENT_BYTES / MIB} MB`;

/** What a person is told when a document is over the limit, wherever it is caught. */
export const HR_DOCUMENT_TOO_LARGE_MESSAGE = `A document may be at most ${MAX_HR_DOCUMENT_LABEL}`;

export const HR_DOCUMENT_EXTENSIONS = [
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".tif",
  ".tiff",
];

export function hrDocumentFileProblem(file: File): string | null {
  const name = file.name.toLowerCase();
  // As the API does: a name with no extension is judged by its content.
  if (
    name.includes(".") &&
    !HR_DOCUMENT_EXTENSIONS.some((extension) => name.endsWith(extension))
  ) {
    return "This type of file is not accepted. Upload a PDF or an image (PNG, JPEG, WebP or TIFF). Save a Word or Excel document as PDF first.";
  }
  return hrDocumentSizeProblem(file.size);
}

/** A message when `size` bytes cannot be uploaded, or null when it can. */
export function hrDocumentSizeProblem(size: number): string | null {
  if (!(Number.isFinite(size) && size > 0)) {
    return "The uploaded file is empty";
  }
  return size > MAX_HR_DOCUMENT_BYTES ? HR_DOCUMENT_TOO_LARGE_MESSAGE : null;
}
