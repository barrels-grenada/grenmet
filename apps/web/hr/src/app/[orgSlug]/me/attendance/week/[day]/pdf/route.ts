import type { NextRequest, NextResponse } from "next/server";
import { downloadPdf } from "@/lib/pdf-download";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

interface PdfContext {
  params: Promise<{ day: string; orgSlug: string }>;
}

/** The person's own week as a PDF; `day` is any day of it. */
export async function GET(
  _request: NextRequest,
  { params }: PdfContext
): Promise<NextResponse> {
  const { day, orgSlug } = await params;
  return downloadPdf({
    fileName: `weekly-time-sheet-${DAY.test(day) ? day : "week"}.pdf`,
    id: day,
    orgSlug,
    path: (id) => `/hr/attendance/week/pdf?day=${id}`,
    pattern: DAY,
    scope: "hr-attendance-week-pdf",
  });
}
