import type { NextRequest, NextResponse } from "next/server";
import { downloadPdf } from "@/lib/pdf-download";

interface PdfContext {
  params: Promise<{ documentId: string; orgSlug: string }>;
}

/**
 * One signed form as it was sent, as a PDF. FastAPI gives it only to its signer, the
 * person it concerns or an HR reader with scope over that person.
 */
export async function GET(
  _request: NextRequest,
  { params }: PdfContext
): Promise<NextResponse> {
  const { documentId, orgSlug } = await params;
  return downloadPdf({
    fileName: "signed-form.pdf",
    id: documentId,
    orgSlug,
    path: (id) => `/hr/signed-documents/${id}/pdf`,
    scope: "hr-signed-document-pdf",
  });
}
