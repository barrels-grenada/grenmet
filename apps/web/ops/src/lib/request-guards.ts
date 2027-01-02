import { getRequestOrigin } from "@barrelsgd/auth/server";
import { NextResponse } from "next/server";
import { budgetFormPage } from "@/lib/budget/pages";
import { env } from "@/lib/env";
import { fleetFormPage } from "@/lib/fleet/pages";
import { airportQuery, securityFormPage } from "@/lib/guarding/pages";
import { inspectionFormPage } from "@/lib/inspections/pages";
import { maintenanceFormPage } from "@/lib/maintenance/pages";
import { lostCookie, SIGNED_OUT_FLASH } from "@/lib/notice";
import { passFormPage } from "@/lib/passes/pages";
import { purchaseFormPage } from "@/lib/purchase/pages";
import { reportFormPage } from "@/lib/report-pages";
import { requestFormPage } from "@/lib/requests/pages";
import { tenancyFormPage } from "@/lib/tenancies/pages";
import { ticketFormPage } from "@/lib/tickets/pages";
import { workFormPage } from "@/lib/work/pages";

/** The page that is asked for, set by `proxy.ts`: a layout does not know its address. */
export const RETURN_TO_HEADER = "x-return-to";

/** Match the sign-in state lifetime so a slow sign-in still shows the notice. */
const SIGN_IN_MAX_AGE = 10 * 60;

/**
 * Cookies are SameSite=Lax and host-only, but other *.barrels.gd hosts are the
 * same site, so a change must come from this host's own pages. A missing Origin
 * is refused too: browsers send it on every cross-origin and form POST.
 */
export function isSameOrigin(headers: Headers): boolean {
  const origin = headers.get("origin");
  return origin !== null && origin === getRequestOrigin(headers);
}

export function wantsJson(request: Request): boolean {
  return (request.headers.get("content-type") ?? "").includes(
    "application/json"
  );
}

const ORG_POST = /^\/api\/org\/([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\/(.+)$/u;
const INCIDENT_POST =
  /^incidents\/([A-Za-z0-9_-]{1,100})\/(?:action|check|close|note|reopen)$/u;
const ENTRY_POST =
  /^log\/entries\/([A-Za-z0-9_-]{1,100})\/(?:comment|follow-up)$/u;
const HANDOVER_POST =
  /^handovers\/([A-Za-z0-9_-]{1,100})\/(?:acknowledge|take-back)$/u;
const NEW_HANDOVER_POST = /^log\/[A-Za-z0-9_-]{1,100}\/handovers$/u;
const LOG_AIRPORT_POST = /^log\/[A-Za-z0-9_-]{1,100}\/airport$/u;
const LOG_FOLLOWING_POST =
  /^log\/([A-Za-z0-9_-]{1,100})\/(?:summary|categories\/[A-Za-z0-9_-]{1,100}\/follow)$/u;

const SAFETY_POST =
  /^safety\/([a-z-]{1,40}\/[A-Za-z0-9_-]{1,100})\/[a-z-]{1,40}$/u;

/** Both session checks use the path because the proxy has no route params. */
function formPage(pathname: string): string {
  const ticket = ticketFormPage(pathname);
  if (ticket) return ticket;
  const [, org, route] = ORG_POST.exec(pathname) ?? [];
  if (!(org && route) || org.length > 100) return "/";
  if (route === "log") return `/${org}/log`;
  if (route === "incident" || route === "log-entry") return `/${org}`;
  const incident = INCIDENT_POST.exec(route);
  if (incident) return `/${org}/incidents/${incident[1]}`;
  const entry = ENTRY_POST.exec(route);
  if (entry) return `/${org}/log/entries/${entry[1]}`;
  const handover = HANDOVER_POST.exec(route);
  if (handover) return `/${org}/log/handovers/${handover[1]}`;
  if (route === "safety/new") return `/${org}/safety/new`;
  const issue = SAFETY_POST.exec(route);
  if (issue) return `/${org}/safety/${issue[1]}`;
  if (NEW_HANDOVER_POST.test(route)) return `/${org}/log/handovers`;
  if (LOG_AIRPORT_POST.test(route)) return `/${org}/log/airports`;
  const following = LOG_FOLLOWING_POST.exec(route);
  if (following) return `/${org}/log/following?log=${following[1]}`;
  return (
    reportFormPage(org, route) ??
    inspectionFormPage(org, route) ??
    fleetFormPage(org, route) ??
    passFormPage(org, route) ??
    securityFormPage(org, route) ??
    tenancyFormPage(org, route) ??
    budgetFormPage(org, route) ??
    workFormPage(org, route) ??
    maintenanceFormPage(org, route) ??
    purchaseFormPage(org, route) ??
    requestFormPage(org, route) ??
    "/"
  );
}

export function signInAfterPost(request: Request) {
  const { pathname, searchParams } = new URL(request.url);
  const back = formPage(pathname);
  const page = back.split("?", 1)[0] ?? "/";
  const query = page.endsWith("/security/reports/new")
    ? airportQuery(searchParams.get("airport"))
    : "";
  const url = new URL("/signin", getRequestOrigin(request.headers));
  url.searchParams.set("returnTo", back + query);
  const response = NextResponse.redirect(url, {
    headers: { "Cache-Control": "no-store" },
    status: 303,
  });
  if (page !== "/") {
    response.cookies.set(lostCookie(page), SIGNED_OUT_FLASH, {
      httpOnly: true,
      maxAge: SIGN_IN_MAX_AGE,
      path: "/",
      sameSite: "lax",
      secure: env.NODE_ENV === "production",
    });
  }
  return response;
}
