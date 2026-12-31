import { isSameOrigin } from "@barrelsgd/auth/server";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { loadPayPeriod } from "@/lib/hr-payroll-period";
import { makePayFile } from "@/lib/hr-payroll-work";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { pageAccountRefusal } from "@/lib/page-account";
import { isUuid } from "@/lib/page-query";
import type { PayFile, PayFileReason } from "@/lib/pay-period-shared";
import { isPayFile } from "@/lib/pay-period-shared";
import { getSession } from "@/lib/session";

interface FileContext {
  params: Promise<{ file: string; orgSlug: string; periodId: string }>;
}

const NAMES: Record<PayFile, string> = {
  bank: "bank-transfer",
  hours: "pay-inputs",
  journal: "gl-journal",
};
const NO_STORE = "private, no-store";

/** The page that has the button of this file: hours stand apart from amounts. */
function pageOf(orgSlug: string, periodId: string, file: string): string {
  const period = `/${encodeURIComponent(orgSlug)}/payroll/${encodeURIComponent(periodId)}`;
  return file === "hours" ? period : `${period}/pay`;
}

function back(to: string, reason: PayFileReason): NextResponse {
  return new NextResponse(null, {
    headers: { "Cache-Control": NO_STORE, Location: `${to}?file=${reason}` },
    status: 303,
  });
}

/** The posted form; an empty one names nobody and is refused. */
async function postedForm(request: Request): Promise<FormData> {
  try {
    return await request.formData();
  } catch {
    return new FormData();
  }
}

/**
 * Makes one pay file and sends it. The API records every one, and the first hours file
 * marks the period as exported, so it is a form that names the account of its page. When
 * there is no file, back to that page with the reason.
 */
export async function POST(
  request: NextRequest,
  { params }: FileContext
): Promise<NextResponse> {
  if (!isSameOrigin(request.headers)) {
    return new NextResponse("This request did not come from this app.", {
      headers: { "Cache-Control": NO_STORE },
      status: 403,
    });
  }
  const { file, orgSlug, periodId } = await params;
  const page = pageOf(orgSlug, periodId, file);
  const data = await postedForm(request);
  const session = await getSession();
  if (!session || pageAccountRefusal(data, session)) {
    // Without a session the page itself leads to sign-in.
    return back(page, "account");
  }
  if (!(isPayFile(file) && isUuid(periodId))) {
    return back(page, "refused");
  }
  const { accessToken } = session;
  const access = await resolveOrganisationAccess(accessToken, orgSlug);
  if (access.state !== "granted") {
    return back(
      page,
      access.state === "unavailable" ? "unavailable" : "refused"
    );
  }
  const load = await loadPayPeriod(
    accessToken,
    access.organisation.id,
    periodId
  );
  if (!load.ok) {
    return back(
      page,
      load.reason === "unavailable" ? "unavailable" : "refused"
    );
  }
  const made = await makePayFile(accessToken, periodId, file);
  if ("reason" in made) {
    return back(page, made.reason);
  }
  return new NextResponse(made.content, {
    headers: {
      "Cache-Control": NO_STORE,
      "Content-Disposition": `attachment; filename="${NAMES[file]}-${access.organisation.slug}-${load.detail.period.start_date}.csv"`,
      "Content-Type": "text/csv; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** A saved address makes nothing by itself: it leads to the page with the button. */
export async function GET(
  _request: NextRequest,
  { params }: FileContext
): Promise<NextResponse> {
  const { file, orgSlug, periodId } = await params;
  return back(pageOf(orgSlug, periodId, file), "again");
}
