import type { HandoverPage, HandoverPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ComponentProps, ReactNode } from "react";
import { ownPage } from "@/components/account-changed/own-page";
import { PageHeader } from "@/components/layout/page-header";
import { INSTRUMENT_CONTACT } from "@/lib/shift/duties";
import {
  carriedItems,
  correctionsOf,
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
import { CorrectionForm } from "./correction-form";
import { fillIn } from "./fill-in";
import type { HandoverOffer } from "./handover-panel";
import { HandoverPanel } from "./handover-panel";
import { HandoverView, heading } from "./handover-view";
import {
  HandoverOrganisation,
  ReadHandoverRecords,
  ReadHandoversAgain,
} from "./read-handover-records";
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

/** What the form starts from: a correction of the newest, or the next shift. */
async function formOf(
  newest: HandoverPublic | null,
  correcting: boolean,
  shift: ShiftWindow | undefined,
  now: Date
): Promise<HandoverOffer | null> {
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

function mayReplace(row: HandoverPublic, canWrite: boolean) {
  return (
    canWrite && row.created_by_me && !row.accepted_at && !row.corrected_by_id
  );
}

function SignedRecord({
  handover,
  canWrite,
  correctable = false,
}: {
  handover: HandoverPublic;
  canWrite: boolean;
  correctable?: boolean;
}) {
  const corrections = correctionsOf(handover);
  const canAdd =
    canWrite &&
    !!handover.accepted_at &&
    !handover.corrected_by_id &&
    corrections.length < 50;
  return (
    <>
      <HandoverView
        canAdd={canAdd}
        correctable={correctable}
        handover={handover}
      />
      {canWrite && handover.accepted_at ? (
        <CorrectionForm
          available={canAdd}
          corrections={corrections}
          handoverId={handover.id}
          seenRemovals={handover.removals.length}
        />
      ) : null}
    </>
  );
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
  const correctable = mayReplace(newest, canWrite);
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
        <SignedRecord
          canWrite={canWrite}
          correctable={correctable}
          handover={newest}
          key={`record-${newest.id}`}
        />
        {correctable ? (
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
          <AcceptForm
            handoverId={newest.id}
            key={newest.id}
            seenRemovals={newest.removals.length}
          />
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
  canWrite,
  opened,
  rows,
}: {
  canRemove: boolean;
  canAccept: boolean;
  canWrite: boolean;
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
              <summary className="min-h-11 cursor-pointer py-3 text-sm">
                {heading(row.shift_title, row.period_from, row.period_to)}
                {correctionsOf(row).length ? " (correction added)" : ""}
                {row.corrected_by_id ? " (corrected later)" : ""}
                {row.accepted_at || row.corrected_by_id
                  ? ""
                  : " (not taken over)"}
              </summary>
              <div className="space-y-4 pt-3">
                <SignedRecord canWrite={canWrite} handover={row} />
                {mayAccept(row, canAccept) ? (
                  <AcceptForm
                    handoverId={row.id}
                    seenRemovals={row.removals.length}
                  />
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
        canWrite={found.can_write}
        opened={opened}
        rows={found.data}
      />
      <Pages {...found} />
    </>
  );
}

function earlierOnFirstPage(
  page: HandoverPage,
  opened: Search["open"],
  empty: boolean
) {
  if (!(empty || page.data.length > 1 || page.total_pages > 1)) return null;
  return (
    <>
      {empty ? (
        <PanelEmpty>No shift handover has been written yet.</PanelEmpty>
      ) : null}
      <Earlier
        canAccept={page.can_accept}
        canRemove={page.can_remove}
        canWrite={page.can_write}
        opened={opened}
        rows={page.data.slice(1)}
      />
      <Pages {...page} />
    </>
  );
}

/** The newest page of the record, around the form of the shift to hand over. */
interface FirstPage {
  above: ReactNode;
  below: ReactNode;
  newestRecord: ReactNode;
  offered: ComponentProps<typeof HandoverPanel>["offered"];
}

async function firstPage(
  page: HandoverPage,
  { correct, open: opened, shift: chosen }: Search
): Promise<FirstPage> {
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
  const correcting =
    correct === "1" && newest !== null && mayReplace(newest, page.can_write);
  const form = page.can_write
    ? await formOf(newest, correcting, next, now)
    : null;
  return {
    newestRecord:
      newest && !correcting ? (
        <NewestPanel
          canAccept={page.can_accept}
          canRemove={page.can_remove}
          canWrite={page.can_write}
          newest={newest}
        />
      ) : null,
    above: (
      <>
        {page.can_write || page.can_accept ? null : (
          <p className="text-muted-foreground text-sm">
            You can read handovers here. Signing one needs the role “Met shift
            staff”, also for an administrator.
          </p>
        )}
        {hours || form || !page.can_write ? null : (
          <PanelUnavailable
            message={`No handover can be written now. ${catalogue.ok ? NO_SHIFT_HOURS : catalogue.message}`}
          />
        )}
      </>
    ),
    below: earlierOnFirstPage(page, opened, !(newest || form)),
    offered: form && {
      form,
      others: open
        .filter((shift) => shift !== next)
        .map(({ start, title }) => ({ start: start.toISOString(), title })),
    },
  };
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
  const first =
    handovers.ok && page === 1 ? await firstPage(handovers.data, search) : null;
  return ownPage(
    <div className="space-y-6">
      <PageHeader
        actions={
          <Button
            className="min-h-11"
            nativeButton={false}
            // A plain link: the browser then asks before it drops what was typed.
            render={<a href="/handover/duties" />}
            variant="outline"
          >
            What each shift owes
          </Button>
        }
        description={`What one shift tells the next. Times are Grenada time. ${INSTRUMENT_CONTACT}`}
        title="Shift handover"
      />
      {handovers.ok ? null : (
        <div className="space-y-3">
          <PanelUnavailable message={handovers.message} />
          {handovers.retryable ? <ReadHandoversAgain /> : null}
        </div>
      )}
      <HandoverOrganisation organisationId={handovers.organisationId}>
        <ReadHandoverRecords
          key={`newest-${page}`}
          retryable={handovers.retryable === true}
        >
          {first?.newestRecord}
        </ReadHandoverRecords>
        {first?.above}
        {/* Always in this place: when the record cannot be read again, what is typed stays. */}
        {page === 1 ? <HandoverPanel offered={first?.offered ?? null} /> : null}
        <ReadHandoverRecords
          key={`earlier-${page}`}
          retryable={handovers.retryable === true}
        >
          {handovers.ok && page > 1 ? (
            <OlderHandovers found={handovers.data} opened={search.open} />
          ) : (
            first?.below
          )}
        </ReadHandoverRecords>
      </HandoverOrganisation>
    </div>
  );
}
