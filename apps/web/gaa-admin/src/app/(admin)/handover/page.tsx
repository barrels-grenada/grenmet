import type { HandoverPage, HandoverPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { INSTRUMENT_CONTACT } from "@/lib/shift/duties";
import type { HandoverSources } from "@/lib/shift/handover";
import {
  carriedItems,
  handoverLines,
  shiftCode,
  shiftsToHandOver,
} from "@/lib/shift/handover";
import type { Reading, ShiftWindow } from "@/lib/shift/shift-status";
import {
  daysToRead,
  grenadaClock,
  shiftHours,
  shiftStatus,
  shiftsAround,
} from "@/lib/shift/shift-status";
import { linesOf, startText } from "../_components/alerts-panel";
import { loadAlerts, loadLatestMetar } from "../_components/home-loaders";
import { pickLatestMetar } from "../_components/latest-metar";
import { AERODROME } from "../_components/next-issues";
import { Panel, PanelEmpty, PanelUnavailable } from "../_components/panel";
import {
  loadAerodromeWarnings,
  loadHandovers,
  loadShiftCatalogue,
  loadShiftRecords,
} from "../_components/shift-loaders";
import { AcceptForm } from "./accept-form";
import type { HandoverFormProps } from "./handover-form";
import { HandoverForm } from "./handover-form";
import { HandoverView, when } from "./handover-view";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Shift handover",
  description: "What one Met Office shift tells the next.",
};

interface Search {
  /** "1" to correct the newest handover. */
  correct?: string | string[];
  /** The start of the shift to hand over, instead of the one that ends now. */
  shift?: string | string[];
}

/** The public warnings as sentences: headline, level and what is to come. */
async function readAlerts(now: Date): Promise<Reading<string[]>> {
  const alerts = await loadAlerts();
  if (!alerts.ok) {
    return { message: "The public warnings could not be read.", ok: false };
  }
  return {
    data: linesOf(alerts.data.data, now.getTime()).map((line) =>
      [
        line.info?.headline ?? line.alert.identifier,
        line.info?.severity,
        startText(line),
      ]
        .filter(Boolean)
        .join(". ")
    ),
    ok: true,
  };
}

async function readMetar(now: Date): Promise<HandoverSources["metar"]> {
  const rows = await loadLatestMetar();
  return rows.ok
    ? { data: pickLatestMetar(rows.data, AERODROME, now), ok: true }
    : rows;
}

async function fillIn(shift: ShiftWindow, now: Date) {
  const [records, alerts, aerodromeWarnings, metar] = await Promise.all([
    loadShiftRecords(daysToRead([shift])),
    readAlerts(now),
    loadAerodromeWarnings(),
    readMetar(now),
  ]);
  return handoverLines(
    shiftStatus(shift, records, now),
    { aerodromeWarnings, alerts, metar, records },
    now
  );
}

const heading = (title: string, from: string, to: string) =>
  `${title}, ${when(from)} to ${grenadaClock(new Date(to))}`;

/** What the form starts from: a correction of the newest, or the next shift. */
async function formOf(
  newest: HandoverPublic | null,
  correcting: boolean,
  shift: ShiftWindow | undefined,
  now: Date
): Promise<HandoverFormProps | null> {
  if (correcting && newest) {
    return {
      carried: carriedItems(newest, true),
      correction: true,
      filledAt: null,
      lines: newest.lines,
      notes: newest.notes,
      previousId: newest.id,
      shift: {
        code: newest.shift_code,
        from: newest.period_from,
        title: newest.shift_title,
        to: newest.period_to,
      },
    };
  }
  if (!shift) return null;
  return {
    carried: carriedItems(newest, false),
    correction: false,
    filledAt: now.toISOString(),
    lines: await fillIn(shift, now),
    notes: [],
    previousId: newest?.id ?? null,
    shift: {
      code: shiftCode(shift),
      from: shift.start.toISOString(),
      title: shift.title,
      to: shift.end.toISOString(),
    },
  };
}

function NewestPanel({
  canWrite,
  newest,
}: {
  canWrite: boolean;
  newest: HandoverPublic;
}) {
  const waiting = newest.accepted_at === null;
  return (
    <Panel
      description={
        waiting
          ? "Waiting for the incoming person to sign."
          : "Signed by both people."
      }
      title={heading(newest.shift_title, newest.period_from, newest.period_to)}
    >
      <div className="space-y-4">
        <HandoverView handover={newest} />
        {canWrite && newest.created_by_me ? (
          <Button
            render={<Link href="/handover?correct=1" />}
            size="sm"
            variant="outline"
          >
            Correct this handover
          </Button>
        ) : null}
        {mayAccept(newest, canWrite) ? (
          <AcceptForm handoverId={newest.id} key={newest.id} />
        ) : null}
      </div>
    </Panel>
  );
}

/** Whether this person may sign as the one who takes over. */
const mayAccept = (row: HandoverPublic, canWrite: boolean): boolean =>
  canWrite &&
  row.accepted_at === null &&
  row.corrected_by_id === null &&
  !row.created_by_me;

function Earlier({
  canWrite,
  rows,
}: {
  canWrite: boolean;
  rows: readonly HandoverPublic[];
}) {
  if (rows.length === 0) return null;
  return (
    <Panel description="The last week, newest first." title="Earlier handovers">
      <ul className="divide-y">
        {rows.map((row) => (
          <li className="py-2" key={row.id}>
            <details>
              <summary className="cursor-pointer text-sm">
                {heading(row.shift_title, row.period_from, row.period_to)}
                {row.corrected_by_id ? " (corrected later)" : ""}
                {row.accepted_at || row.corrected_by_id
                  ? ""
                  : " (not taken over)"}
              </summary>
              <div className="pt-3">
                <HandoverView handover={row} />
                {mayAccept(row, canWrite) ? (
                  <AcceptForm handoverId={row.id} />
                ) : null}
              </div>
            </details>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/** The other shifts that still have no handover, for a writer who means one. */
function OtherShifts({ shifts }: { shifts: readonly ShiftWindow[] }) {
  if (shifts.length === 0) return null;
  return (
    <p className="text-muted-foreground mb-4 text-sm">
      Another shift?{" "}
      {shifts.map((shift) => (
        <Link
          className="text-foreground mr-3 underline underline-offset-4"
          href={`/handover?shift=${encodeURIComponent(shift.start.toISOString())}`}
          key={shift.start.toISOString()}
        >
          {shift.title}, {when(shift.start.toISOString())}
        </Link>
      ))}
    </p>
  );
}

async function handoverPanels(
  page: HandoverPage,
  { correct, shift: chosen }: Search
) {
  const now = new Date();
  const catalogue = await loadShiftCatalogue();
  const { complete, hours } = shiftHours(catalogue.ok ? catalogue.data : []);
  const { current, previous } = shiftsAround(now, hours);
  const newest = page.data[0] ?? null;
  const open = shiftsToHandOver(
    previous ? [...current, previous] : current,
    page.data,
    now
  );
  const next =
    open.find((shift) => shift.start.toISOString() === chosen) ?? open[0];
  const correcting = correct === "1" && newest?.created_by_me === true;
  const form = page.can_write
    ? await formOf(newest, correcting, next, now)
    : null;
  return (
    <>
      {newest && !correcting ? (
        <NewestPanel canWrite={page.can_write} newest={newest} />
      ) : null}
      {form ? (
        <Panel
          description="For the person who is leaving. Filled in from the saved records; add what the next shift needs to know."
          title={`${form.correction ? "Correct" : "Hand over"}: ${heading(form.shift.title, form.shift.from, form.shift.to)}`}
        >
          {complete || form.correction ? null : (
            <p className="text-muted-foreground mb-4 text-sm">
              The roster's shift list could not be used, so the usual shift
              hours are shown.
            </p>
          )}
          {form.correction ? null : (
            <OtherShifts shifts={open.filter((shift) => shift !== next)} />
          )}
          <HandoverForm
            {...form}
            key={`${form.shift.from}-${form.correction}`}
          />
        </Panel>
      ) : null}
      {newest || form ? null : (
        <PanelEmpty>No shift handover has been written yet.</PanelEmpty>
      )}
      <Earlier canWrite={page.can_write} rows={page.data.slice(1)} />
    </>
  );
}

export default async function ShiftHandoverPage({
  searchParams,
}: {
  searchParams: Promise<Search>;
}) {
  const [search, handovers] = await Promise.all([
    searchParams,
    loadHandovers(),
  ]);
  return (
    <div className="space-y-6">
      <PageHeader
        description={`What one shift tells the next. Times are Grenada time. ${INSTRUMENT_CONTACT}`}
        title="Shift handover"
      />
      {handovers.ok ? (
        await handoverPanels(handovers.data, search)
      ) : (
        <PanelUnavailable message={handovers.message} />
      )}
    </div>
  );
}
