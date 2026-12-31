import type { Metadata } from "next";
import { PunchForm } from "@/components/approval-forms";
import { openApprovals } from "@/components/approval-gate";
import { DoneMessage } from "@/components/done-message";
import { MyScreenHeader } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink } from "@/components/setup-screen";
import { APPROVAL_KEY, doneNotice, PUNCH_KEYS } from "@/lib/approval-shared";
import { grenadaTime } from "@/lib/approval-time";
import type { HrLoad } from "@/lib/hr-load";
import type { WaitingPunches } from "@/lib/hr-punch-approvals";
import { loadWaitingPunches } from "@/lib/hr-punch-approvals";
import { formatRecordDate } from "@/lib/my-record-format";

export const metadata: Metadata = { title: "Phone punches" };

export const dynamic = "force-dynamic";

interface PunchesProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ done?: string | string[] }>;
}

/** Arrivals and departures that staff recorded from a phone, at `/<orgSlug>/approvals/punches`. */
export default async function PunchesPage({
  params,
  searchParams,
}: PunchesProps) {
  const { orgSlug } = await params;
  const gate = await openApprovals(
    orgSlug,
    "approvals/punches",
    "Phone punches",
    PUNCH_KEYS
  );
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, keys, organisation, organisations } = gate;
  const notice = doneNotice((await searchParams).done);
  const load = await loadWaitingPunches(accessToken, organisation.id);
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Phone punches"
      >
        {keys.has(APPROVAL_KEY) ? (
          <BackLink href={`/${organisation.slug}/approvals`}>
            Back to approvals
          </BackLink>
        ) : null}
      </MyScreenHeader>
      <p className="max-w-xl text-sm">
        Staff recorded these arrivals and departures from their phone. They
        count as attendance only once you approve them.
      </p>
      {notice ? <DoneMessage>{notice}</DoneMessage> : null}
      <Punches keys={keys} load={load} orgSlug={organisation.slug} />
    </OrganisationPage>
  );
}

function Punches({
  keys,
  load,
  orgSlug,
}: {
  keys: ReadonlySet<string>;
  load: HrLoad<WaitingPunches>;
  orgSlug: string;
}) {
  if (!load.ok) {
    return load.reason === "not-granted" ? (
      <p className="text-muted-foreground">
        Your Barrels HR access does not include reviewing phone punches.
      </p>
    ) : (
      <p className="text-muted-foreground" role="alert">
        We could not load the phone punches just now. Refresh the page to try
        again.
      </p>
    );
  }
  const { elsewhere, punches } = load.value;
  return (
    <>
      {punches.length === 0 ? (
        <p className="text-muted-foreground">
          No phone punches are waiting for you here.
        </p>
      ) : (
        <ul
          aria-label="Phone punches waiting"
          className="divide-border divide-y rounded-lg border"
        >
          {punches.map((punch) => {
            const arrival = punch.kind === "ARRIVE";
            const kind = arrival ? "Arrival" : "Departure";
            return (
              <li
                className="flex flex-col gap-3 px-4 py-3 lg:flex-row lg:items-start lg:justify-between"
                key={punch.id}
              >
                <div className="min-w-0 space-y-0.5 text-sm wrap-anywhere">
                  <p className="font-medium">
                    {kind} of {punch.employee_name}
                  </p>
                  <p>
                    {grenadaTime(punch.punched_at)}, {punch.site_name}
                  </p>
                  <p className="text-muted-foreground">
                    Shift {punch.shift_code} on{" "}
                    {formatRecordDate(punch.shift_date)}
                  </p>
                </div>
                <PunchForm
                  arrival={arrival}
                  canApprove={keys.has("attendance.punches.approve")}
                  canReject={keys.has("attendance.punches.reject")}
                  label={`${kind.toLowerCase()} of ${punch.employee_name}`}
                  orgSlug={orgSlug}
                  punchId={punch.id}
                />
              </li>
            );
          })}
        </ul>
      )}
      {elsewhere > 0 ? (
        <p className="text-muted-foreground text-sm">
          {elsewhere} more {elsewhere === 1 ? "is" : "are"} waiting for you in
          another organisation.
        </p>
      ) : null}
    </>
  );
}
