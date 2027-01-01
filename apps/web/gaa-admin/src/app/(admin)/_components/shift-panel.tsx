import type { HandoverPublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Route } from "next";
import Link from "next/link";
import type { ComponentProps } from "react";
import { grenadaClock } from "@/lib/shift/clock";
import { INSTRUMENT_CONTACT } from "@/lib/shift/duties";
import { carriedItems, correctionsOf } from "@/lib/shift/handover";
import type {
  DutyState,
  DutyStatus,
  ShiftRecords,
  ShiftWindow,
} from "@/lib/shift/shift-status";
import {
  daysToRead,
  NO_SHIFT_HOURS,
  shiftHours,
  shiftStatus,
  shiftsAround,
  stillOpen,
} from "@/lib/shift/shift-status";
import { switchedOn } from "@/lib/switched-on";
import { Panel } from "./panel";
import type { SendableReport } from "./sent-form";
import { SentForm } from "./sent-form";
import {
  loadLatestHandover,
  loadShiftCatalogue,
  loadShiftRecords,
} from "./shift-loaders";

const BADGES: Record<
  DutyState,
  { label: string; variant: ComponentProps<typeof Badge>["variant"] }
> = {
  check: { label: "Check", variant: "light-warning" },
  draft: { label: "Draft", variant: "light-info" },
  elsewhere: { label: "Not recorded here", variant: "light-light" },
  issued: { label: "Issued", variant: "light-success" },
  late: { label: "Late", variant: "light-error" },
  "not-started": { label: "Not started", variant: "light-light" },
  unknown: { label: "Cannot tell", variant: "light-light" },
};

const WAITING = new Set<DutyState>(["draft", "elsewhere", "not-started"]);

function labelOf(duty: DutyStatus): string {
  if (duty.type === "report") {
    if (duty.state === "issued") return "Sent";
    if (duty.state === "not-started") return "Too early to tell";
  }
  // An observation is entered and approved, not issued.
  if (duty.type === "observation" && duty.state === "issued") return "Done";
  if (duty.state === "late" && duty.draftSaved) return "Late, draft saved";
  return BADGES[duty.state].label;
}

function DutyRow({ duty }: { duty: DutyStatus }) {
  return (
    <li className="flex items-center gap-x-3 py-2 text-sm">
      <span className="w-12 shrink-0 font-mono tabular-nums">
        {grenadaClock(duty.at)}
      </span>
      {/* On a phone the remarks go under the title. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <Link
          className="focus-visible:ring-ring rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2"
          href={duty.href as Route}
        >
          {duty.title}
        </Link>
        {duty.dueBy && WAITING.has(duty.state) ? (
          <span className="text-muted-foreground text-xs">
            by {grenadaClock(duty.dueBy)} at the latest
          </span>
        ) : null}
        {duty.note ? (
          <span className="text-muted-foreground text-xs">{duty.note}</span>
        ) : null}
      </div>
      <Badge variant={BADGES[duty.state].variant}>{labelOf(duty)}</Badge>
    </li>
  );
}

function ShiftDuties({
  duties,
  shift,
}: {
  duties: DutyStatus[];
  shift: ShiftWindow;
}) {
  const id = `shift-${shift.key}`;
  const issues = duties.filter(
    (duty) => duty.type === "product" || duty.type === "taf"
  );
  const observations = duties.filter((duty) => duty.type === "observation");
  const reports = duties.filter((duty) => duty.type === "report");
  return (
    <section aria-labelledby={id}>
      <h3 className="text-sm font-medium" id={id}>
        {shift.title}, {grenadaClock(shift.start)} to {grenadaClock(shift.end)}
      </h3>
      <div className="mt-1 grid gap-x-8 gap-y-3 lg:grid-cols-2">
        <div>
          <h4 className="text-muted-foreground text-xs">Forecasts and TAFs</h4>
          <ul className="divide-y">
            {issues.map((duty) => (
              <DutyRow duty={duty} key={duty.id} />
            ))}
          </ul>
        </div>
        <div>
          <h4 className="text-muted-foreground text-xs">Hourly observations</h4>
          {observations.length > 0 ? (
            <ul className="divide-y">
              {observations.map((duty) => (
                <DutyRow duty={duty} key={duty.id} />
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground py-2 text-sm">
              The station has no observer hours in this shift.
            </p>
          )}
        </div>
        {reports.length > 0 ? (
          <div>
            <h4 className="text-muted-foreground text-xs">
              METARs and SPECIs sent, as seen on aviationweather.gov or recorded
            </h4>
            <ul className="divide-y">
              {reports.map((duty) => (
                <DutyRow duty={duty} key={duty.id} />
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** What can be recorded as sent, what is late or not seen outside on top. */
function sendable(duties: readonly DutyStatus[]): SendableReport[] {
  const urgent = new Set<DutyState>(["late", "check"]);
  // Two shifts overlap for a while, and both have what was sent then.
  const once = new Map(duties.map((duty) => [duty.id, duty]));
  return [...once.values()]
    .filter((duty) => duty.type === "report" || duty.type === "taf")
    .sort(
      (a, b) =>
        Number(urgent.has(b.state)) - Number(urgent.has(a.state)) ||
        b.at.getTime() - a.at.getTime()
    )
    .map((duty) => {
      const metar = duty.title.startsWith("METAR") ? "METAR" : "SPECI";
      return {
        forAt: duty.forAt.toISOString(),
        kind: duty.type === "taf" ? "TAF" : metar,
        label: duty.title,
      };
    });
}

/** The sentences of the sources that could not be read. */
function problems(records: ShiftRecords): string[] {
  // Without the TAF desk its refusal is normal, and the rows say so already.
  return [records.products, records.observations, records.reports].flatMap(
    (reading) => (reading.ok ? [] : [reading.message])
  );
}

function LastHandover({ handover }: { handover: HandoverPublic | null }) {
  if (!handover) return null;
  const openItems = carriedItems(handover, false);
  return (
    <section aria-labelledby="last-handover" className="space-y-1">
      <h3 className="text-sm font-medium" id="last-handover">
        Last handover
      </h3>
      <Link className="text-primary text-sm hover:underline" href="/handover">
        {handover.shift_title}
      </Link>
      <p className="text-muted-foreground text-xs">
        {handover.accepted_at
          ? "Signed by both people."
          : "Waiting for the incoming person to sign."}
      </p>
      {correctionsOf(handover).length ? (
        <p className="text-sm font-medium">Correction added.</p>
      ) : null}
      {openItems.length > 0 ? (
        <ul aria-label="Open items" className="divide-y text-sm">
          {openItems.map((item) => (
            <li className="py-1 break-words" key={item.key}>
              {item.text}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground text-xs">No open items.</p>
      )}
    </section>
  );
}

/**
 * What the shift at work owes and where each duty stands, from the saved
 * products, TAFs and register hours, with what the shift before left open.
 */
export async function ShiftPanel({ className }: { className?: string }) {
  if (!(await switchedOn(["met-shift-page"])).has("met-shift-page"))
    return null;
  const now = new Date();
  const catalogue = await loadShiftCatalogue();
  const hours = catalogue.ok ? shiftHours(catalogue.data) : null;
  const { current, previous } = hours
    ? shiftsAround(now, hours)
    : { current: [], previous: null };
  const shifts = previous ? [...current, previous] : current;
  const [records, lastHandover] = await Promise.all([
    loadShiftRecords(daysToRead(shifts)),
    loadLatestHandover(),
  ]);
  const handover = lastHandover.ok ? lastHandover.data : null;
  const leftOpen = previous
    ? stillOpen(shiftStatus(previous, records, now))
    : [];
  const notes = problems(records);
  if (!lastHandover.ok) notes.push(lastHandover.message);
  if (!hours) notes.unshift(catalogue.ok ? NO_SHIFT_HOURS : catalogue.message);

  return (
    <Panel
      action={
        handover ? undefined : { href: "/handover", label: "Shift handover" }
      }
      className={className}
      description="What this shift owes, from the saved records. Times are Grenada time."
      title="This shift"
    >
      <div className="space-y-5">
        {notes.length > 0 ? (
          <ul className="text-muted-foreground space-y-1 text-xs">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : null}
        <LastHandover handover={handover} />
        {previous && leftOpen.length > 0 ? (
          <section aria-labelledby="shift-left-open">
            <h3 className="text-sm font-medium" id="shift-left-open">
              Left open by the {previous.title.toLowerCase()}
            </h3>
            <ul className="mt-1 divide-y">
              {leftOpen.map((duty) => (
                <DutyRow duty={duty} key={duty.id} />
              ))}
            </ul>
          </section>
        ) : null}
        {current.map((shift) => (
          <ShiftDuties
            duties={shiftStatus(shift, records, now)}
            key={shift.key}
            shift={shift}
          />
        ))}
        {records.reports.ok && records.reports.data.can_record ? (
          <SentForm
            reports={sendable(
              shifts.flatMap((shift) => shiftStatus(shift, records, now))
            )}
            sent={records.reports.data.sent}
          />
        ) : null}
        {hours && current.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No shift is at work now, by the shift hours in the roster.
          </p>
        ) : null}
        <p className="text-muted-foreground text-xs">{INSTRUMENT_CONTACT}</p>
      </div>
    </Panel>
  );
}
