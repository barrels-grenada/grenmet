import type { HandoverPage, HandoverPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { grenadaClock } from "@/lib/shift/clock";
import { INSTRUMENT_CONTACT } from "@/lib/shift/duties";
import {
  carriedItems,
  shiftCode,
  shiftsToHandOver,
} from "@/lib/shift/handover";
import type { ShiftWindow } from "@/lib/shift/shift-status";
import {
  NO_SHIFT_HOURS,
  shiftHours,
  shiftsAround,
} from "@/lib/shift/shift-status";
import { switchedOn } from "@/lib/switched-on";
import { Panel, PanelEmpty, PanelUnavailable } from "../_components/panel";
import {
  loadHandovers,
  loadShiftCatalogue,
} from "../_components/shift-loaders";
import { AcceptForm } from "./accept-form";
import { fillIn } from "./fill-in";
import type { HandoverFormProps } from "./handover-form";
import { HandoverForm } from "./handover-form";
import { HandoverView, when } from "./handover-view";
import { RemoveForm } from "./remove-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Shift handover",
  description: "What one Met Office shift tells the next.",
};

interface Search {
  /** "1" to correct the newest handover. */
  correct?: string | string[];
  /** The id of an earlier handover to show unfolded, from a link to it. */
  open?: string | string[];
  /** Which page of the record, for the older ones; the forms are on the first. */
  page?: string | string[];
  /** The start of the shift to hand over, instead of the one that ends now. */
  shift?: string | string[];
}

/** More than a century of shifts. */
const MAX_PAGE = 10_000;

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
      lines: newest.lines,
      notes: newest.notes,
      previousId: newest.id,
      previousRemovals: newest.removals.length,
      readAt: now.toISOString(),
      shift: {
        code: newest.shift_code,
        from: newest.period_from,
        // The lines of a correction are not read again.
        owesFrom: newest.period_from,
        title: newest.shift_title,
        to: newest.period_to,
      },
    };
  }
  if (!shift) return null;
  return {
    carried: carriedItems(newest, false),
    correction: false,
    lines: await fillIn(shift, now),
    notes: [],
    previousId: newest?.id ?? null,
    previousRemovals: 0,
    readAt: now.toISOString(),
    shift: {
      code: shiftCode(shift),
      from: shift.start.toISOString(),
      owesFrom: shift.owesFrom.toISOString(),
      title: shift.title,
      to: shift.end.toISOString(),
    },
  };
}

function NewestPanel({
  canRemove,
  canAccept,
  canWrite,
  newest,
}: {
  canAccept: boolean;
  canRemove: boolean;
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
            className="min-h-11"
            render={<a href="/handover?correct=1" />}
            size="sm"
            variant="outline"
          >
            Correct this handover
          </Button>
        ) : null}
        {mayAccept(newest, canAccept) ? (
          <AcceptForm handoverId={newest.id} key={newest.id} />
        ) : null}
        {canRemove ? (
          <RemoveForm handoverId={newest.id} key={`remove-${newest.id}`} />
        ) : null}
      </div>
    </Panel>
  );
}

/** Whether this person may sign as the one who takes over. */
const mayAccept = (row: HandoverPublic, canAccept: boolean): boolean =>
  canAccept &&
  row.accepted_at === null &&
  row.corrected_by_id === null &&
  !row.created_by_me;

function Earlier({
  canRemove,
  canAccept,
  opened,
  rows,
}: {
  canRemove: boolean;
  canAccept: boolean;
  /** The handover that a link asked for. */
  opened: Search["open"];
  rows: readonly HandoverPublic[];
}) {
  if (rows.length === 0) return null;
  return (
    <Panel description="Newest first." title="Earlier handovers">
      <ul className="divide-y">
        {rows.map((row) => (
          <li className="py-2" key={row.id}>
            <details id={row.id} open={row.id === opened}>
              <summary className="cursor-pointer text-sm">
                {heading(row.shift_title, row.period_from, row.period_to)}
                {row.corrected_by_id ? " (corrected later)" : ""}
                {row.accepted_at || row.corrected_by_id
                  ? ""
                  : " (not taken over)"}
              </summary>
              <div className="space-y-4 pt-3">
                <HandoverView handover={row} />
                {mayAccept(row, canAccept) ? (
                  <AcceptForm handoverId={row.id} />
                ) : null}
                {canRemove ? <RemoveForm handoverId={row.id} /> : null}
              </div>
            </details>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/**
 * The other shifts that still have no handover, for a writer who means one.
 * Plain links: the browser then asks before it drops what was typed.
 */
function OtherShifts({ shifts }: { shifts: readonly ShiftWindow[] }) {
  if (shifts.length === 0) return null;
  return (
    <p className="text-muted-foreground mb-4 text-sm">
      Another shift?{" "}
      {shifts.map((shift) => (
        <a
          className="text-foreground mr-3 underline underline-offset-4"
          href={`/handover?shift=${encodeURIComponent(shift.start.toISOString())}`}
          key={shift.start.toISOString()}
        >
          {shift.title}, {when(shift.start.toISOString())}
        </a>
      ))}
    </p>
  );
}

/** To the older handovers and back. The record has no end date. */
function Pages({ page, total_pages }: HandoverPage) {
  if (total_pages <= 1) return null;
  return (
    <nav aria-label="Older and newer handovers" className="flex gap-3">
      {page > 1 ? (
        <Button
          className="min-h-11"
          render={<a href={`/handover?page=${page - 1}`} />}
          size="sm"
          variant="outline"
        >
          Newer
        </Button>
      ) : null}
      {page < total_pages ? (
        <Button
          className="min-h-11"
          render={<a href={`/handover?page=${page + 1}`} />}
          size="sm"
          variant="outline"
        >
          Older
        </Button>
      ) : null}
    </nav>
  );
}

function OlderHandovers({
  found,
  opened,
}: {
  found: HandoverPage;
  opened: Search["open"];
}) {
  return (
    <>
      {found.data.length === 0 ? (
        <PanelEmpty>There are no handovers this old.</PanelEmpty>
      ) : null}
      <Earlier
        canAccept={found.can_accept}
        canRemove={found.can_remove}
        opened={opened}
        rows={found.data}
      />
      <Pages {...found} />
    </>
  );
}

async function handoverPanels(
  page: HandoverPage,
  { correct, open: opened, shift: chosen }: Search
) {
  const now = new Date();
  const catalogue = await loadShiftCatalogue();
  const hours = catalogue.ok ? shiftHours(catalogue.data) : null;
  const { current, previous } = hours
    ? shiftsAround(now, hours)
    : { current: [], previous: null };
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
        <NewestPanel
          canAccept={page.can_accept}
          canRemove={page.can_remove}
          canWrite={page.can_write}
          newest={newest}
        />
      ) : null}
      {hours || form || !page.can_write ? null : (
        <PanelUnavailable
          message={`No handover can be written now. ${catalogue.ok ? NO_SHIFT_HOURS : catalogue.message}`}
        />
      )}
      {form ? (
        <Panel
          description="For the person who is leaving. Filled in from the saved records; add what the next shift needs to know."
          title={`${form.correction ? "Correct" : "Hand over"}: ${heading(form.shift.title, form.shift.from, form.shift.to)}`}
        >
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
      <Earlier
        canAccept={page.can_accept}
        canRemove={page.can_remove}
        opened={opened}
        rows={page.data.slice(1)}
      />
      <Pages {...page} />
    </>
  );
}

export default async function ShiftHandoverPage({
  searchParams,
}: {
  searchParams: Promise<Search>;
}) {
  if (!(await switchedOn(["met-shift-page"])).has("met-shift-page")) notFound();
  const search = await searchParams;
  const asked = Math.floor(Number(search.page));
  const page = asked > 1 && asked <= MAX_PAGE ? asked : 1;
  const handovers = await loadHandovers(page);
  return (
    <div className="space-y-6">
      <PageHeader
        actions={
          <Button
            className="min-h-11"
            nativeButton={false}
            render={<Link href="/handover/duties" />}
            variant="outline"
          >
            What each shift owes
          </Button>
        }
        description={`What one shift tells the next. Times are Grenada time. ${INSTRUMENT_CONTACT}`}
        title="Shift handover"
      />
      {handovers.ok ? null : <PanelUnavailable message={handovers.message} />}
      {handovers.ok && page > 1 ? (
        <OlderHandovers found={handovers.data} opened={search.open} />
      ) : null}
      {handovers.ok && page === 1
        ? await handoverPanels(handovers.data, search)
        : null}
    </div>
  );
}
