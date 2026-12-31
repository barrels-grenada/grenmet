import type { NextRequest, NextResponse } from "next/server";
import { downloadPdf } from "@/lib/pdf-download";

interface PdfContext {
  params: Promise<{ orgSlug: string; payslipId: string }>;
}

/**
 * One payslip as a PDF. FastAPI checks the owner (or organisation-wide payroll
 * authority), the two-step-verified session and its download rate limit.
 */
export async function GET(
  _request: NextRequest,
  { params }: PdfContext
): Promise<NextResponse> {
  const { orgSlug, payslipId } = await params;
  return downloadPdf({
    fileName: "payslip.pdf",
    id: payslipId,
    orgSlug,
    path: (id) => `/hr/payroll/payslips/${id}/pdf`,
    scope: "hr-payslip-pdf",
  });
}
