import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { DailyStatusForm } from "@/components/daily-status-form";
import type { SignatureChoice } from "@/components/leave-request-form";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import {
  checkStatusPick,
  likelyReport,
  STATUS_SHIFTS,
} from "@/lib/daily-status-state";
import { loadStatusStaffing } from "@/lib/hr-daily-status";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMyShifts } from "@/lib/hr-my-shifts";
import { loadMySignature } from "@/lib/hr-my-signature";
import { grenadaHour, todayInGrenada } from "@/lib/roster-format";

/** Where the person saves a signature until this app has its own screen. */
const SIGNATURE_PORTAL_PATH = "/profile?tab=signature";

export const metadata: Metadata = {
  title: "Daily status report",
};

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ date?: string; shift?: string }>;
}

/**
 * The daily status report at `/<orgSlug>/forms/status`. The slug is checked
 * first. Step 1 is a plain GET form for the day and shift; step 2 reads the
 * planned roster for the person's own department (`GET /hr/me/employment`,
 * `GET /hr/status-reports/staffing`) and shows the form. Reading, approving
 * and the PDF stay in the portal.
 */
export default async function DailyStatusPage({ params, searchParams }: Props) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(orgSlug, "forms/status");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const employment = await loadMyEmployment(accessToken, organisation.id);

  return (
    <OrganisationPage>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Daily status report"
      >
        <Link
          className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
          href={`/${organisation.slug}/forms` as Route}
        >
          Back to HR forms
        </Link>
      </MyScreenHeader>
      {
        await renderBody(employment, {
          accessToken,
          date: query.date ?? "",
          orgSlug: organisation.slug,
          shift: query.shift ?? "",
        })
      }
    </OrganisationPage>
  );
}

async function renderBody(
  employment: Awaited<ReturnType<typeof loadMyEmployment>>,
  pick: { accessToken: string; date: string; orgSlug: string; shift: string }
) {
  if (!employment.ok) {
    if (employment.reason === "not-granted") {
      return (
        <p className="text-muted-foreground">
          You cannot file a daily status report in this organisation.
        </p>
      );
    }
    if (employment.reason === "not-employed") {
      return (
        <p className="text-muted-foreground">
          You have no current employment record in this organisation, so you
          cannot file a daily status report here.
        </p>
      );
    }
    return (
      <p className="text-muted-foreground" role="alert">
        We could not load your employment record just now. Refresh the page to
        try again.
      </p>
    );
  }
  const departmentId = employment.employment.department_id;
  if (!departmentId) {
    return (
      <p className="text-muted-foreground">
        Your employment record has no department yet, so you cannot file a daily
        status report. Ask HR to add one.
      </p>
    );
  }
  const picked = pick.date !== "" || pick.shift !== "";
  const problem = picked ? checkStatusPick(pick.date, pick.shift) : null;
  if (!picked) {
    const today = todayInGrenada();
    const shifts = await loadMyShifts(pick.accessToken, today);
    const likely = likelyReport(shifts, today, grenadaHour());
    return (
      <PickForm
        hint={pickHint(shifts !== null, likely.shift)}
        pick={likely}
        problem={null}
      />
    );
  }
  if (problem) {
    return <PickForm pick={pick} problem={problem} />;
  }
  const roster = await loadStatusStaffing(
    pick.accessToken,
    departmentId,
    pick.date,
    pick.shift
  );
  if (!roster.ok) {
    return roster.reason === "refused" ? (
      <div className="space-y-3">
        <p className="text-muted-foreground">{roster.message}</p>
        <PickForm pick={pick} problem={null} />
      </div>
    ) : (
      <p className="text-muted-foreground" role="alert">
        We could not load the roster for this shift just now. Refresh the page
        to try again.
      </p>
    );
  }
  const signatureLoad = await loadMySignature(pick.accessToken);
  return (
    <DailyStatusForm
      date={pick.date}
      departmentName={employment.employment.department_name ?? ""}
      entries={roster.staffing.entries}
      orgSlug={pick.orgSlug}
      requestId={crypto.randomUUID()}
      shift={pick.shift}
      signature={signatureChoice(signatureLoad)}
      signatureHref={portalHref(env.GAA_ADMIN_APP_URL, SIGNATURE_PORTAL_PATH)}
    />
  );
}

/** What the shift field says about itself; a filled-in one names its source. */
function pickHint(rosterRead: boolean, shift: string): string {
  if (!rosterRead) {
    return "We could not read the roster just now. Choose the shift.";
  }
  return shift
    ? "Your own shift, from the published roster. Check the day and the shift before you continue."
    : "The published roster gives no morning, evening or night shift for you today. Choose the shift.";
}

function PickForm({
  hint,
  pick,
  problem,
}: {
  /** Where a filled-in day and shift come from. */
  hint?: string;
  pick: { date: string; shift: string };
  problem: string | null;
}) {
  return (
    <form className="grid max-w-md gap-4" method="get">
      <label className="grid gap-1" htmlFor="status-day">
        Day
        <input
          className="border-input bg-background block min-h-11 w-full rounded-md border px-3"
          defaultValue={pick.date}
          id="status-day"
          name="date"
          required
          type="date"
        />
      </label>
      <label className="grid gap-1" htmlFor="status-shift">
        Shift
        <select
          aria-describedby={hint ? "status-hint" : undefined}
          className="border-input bg-background block min-h-11 w-full rounded-md border px-3"
          defaultValue={pick.shift}
          id="status-shift"
          name="shift"
          required
        >
          <option value="">Choose the shift</option>
          {STATUS_SHIFTS.map((shift) => (
            <option key={shift} value={shift}>
              {shift}
            </option>
          ))}
        </select>
      </label>
      {hint ? (
        <p className="text-muted-foreground -mt-3 text-sm" id="status-hint">
          {hint}
        </p>
      ) : null}
      {problem ? <p role="alert">{problem}</p> : null}
      <div>
        <Button type="submit">Continue</Button>
      </div>
    </form>
  );
}

function signatureChoice(
  load: Awaited<ReturnType<typeof loadMySignature>>
): SignatureChoice {
  if (!load.ok) {
    return { state: "unavailable" };
  }
  if (!load.signature) {
    return { state: "missing" };
  }
  return {
    state: "saved",
    imageDataUrl: load.signature.image_data_url,
    version: load.signature.version,
  };
}
