"use client";

// Client notes (#2054; design: docs/design/bookings.md, Studio, "Client notes"):
// the business's private notes about the booking's customer, such as a colour
// formula, an allergy or a preference. Any team member reads and edits them. They
// sit high on the booking page so an allergy is seen before the appointment. The
// text is plain: shown with its line breaks, never as HTML.

import type {
  BookingCustomerNotes,
  BookingCustomerNoteVersion,
} from "@barrelsgd/api-client";
import { formatDateTime } from "@barrelsgd/bookings-web/lib/booking-format";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import {
  useActionState,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { saveCustomerNotesAction } from "@/app/studio/[orgSlug]/bookings/[id]/actions";
import {
  CARD,
  PRIMARY_ACTION,
  SECONDARY_ACTION,
} from "@/components/studio/studio-ui";
import { keepValuesOnSubmit } from "@/lib/keep-values";
import type { ActionState } from "@/lib/studio-action-state";
import { IDLE } from "@/lib/studio-action-state";
import { useHydrated } from "@/lib/use-hydrated";

export const NOTES_MAX = 2000;
/** The API returns at most this many versions, newest first. */
const HISTORY_LIMIT = 50;

export interface CustomerNotesProps {
  bookingId: string;
  customerId: string;
  /** As the booking shows it; empty falls back to "this customer". */
  customerName: string;
  /** Every saved version, newest first; null when it could not be read. */
  history: BookingCustomerNoteVersion[] | null;
  orgSlug: string;
  /** The notes as read, or null when they could not be read. */
  record: BookingCustomerNotes | null;
  timezone: string;
}

export function CustomerNotes({
  bookingId,
  customerId,
  customerName,
  history,
  orgSlug,
  record,
  timezone,
}: CustomerNotesProps) {
  const loaded = record !== null;
  const notes = record?.staff_notes ?? null;
  const updatedAt = record?.updated_at ?? null;
  const updatedBy = record?.updated_by_name ?? null;
  const hydrated = useHydrated();
  const [editing, setEditing] = useState(false);
  // Hidden when the editor reopens, so an old "Notes saved." does not linger.
  const [showNotice, setShowNotice] = useState(false);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const titleId = useId();

  const run = useCallback(
    async (previous: ActionState, data: FormData): Promise<ActionState> => {
      const result = await saveCustomerNotesAction(
        orgSlug,
        bookingId,
        customerId,
        previous,
        data
      );
      if (result.status === "success") {
        setEditing(false);
      }
      setShowNotice(true);
      return result;
    },
    [bookingId, customerId, orgSlug]
  );
  const [state, formAction, pending] = useActionState(run, IDLE);

  useEffect(() => {
    if (state.status === "success" || state.status === "error") {
      noticeRef.current?.focus();
    }
  }, [state]);

  const canEdit = loaded && !editing;

  return (
    <section aria-labelledby={titleId} className={`${CARD} space-y-3`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="text-foreground text-lg font-semibold" id={titleId}>
            Client notes
          </h2>
          <p className="text-muted-foreground text-sm">
            Only your team sees these: formulas, allergies, preferences.
          </p>
        </div>
        {canEdit ? (
          <button
            className={SECONDARY_ACTION}
            disabled={!hydrated}
            onClick={() => {
              setShowNotice(false);
              setEditing(true);
            }}
            type="button"
          >
            {notes ? "Edit notes" : "Add notes"}
          </button>
        ) : null}
      </div>

      {editing ? (
        <NotesForm
          customerName={customerName || "this customer"}
          formAction={formAction}
          hydrated={hydrated}
          notes={notes}
          onCancel={() => setEditing(false)}
          pending={pending}
        />
      ) : (
        <>
          <NotesView
            loaded={loaded}
            notes={notes}
            timezone={timezone}
            updatedAt={updatedAt}
            updatedBy={updatedBy}
          />
          {loaded ? (
            <NotesHistory timezone={timezone} versions={history} />
          ) : null}
        </>
      )}

      {showNotice &&
      (state.status === "success" || state.status === "error") ? (
        <p
          className="text-foreground text-sm"
          ref={noticeRef}
          role={state.status === "error" ? "alert" : "status"}
          tabIndex={-1}
        >
          {state.status === "error"
            ? `${state.message} ${state.nextStep}`
            : state.message}
        </p>
      ) : null}
    </section>
  );
}

function NotesView({
  loaded,
  notes,
  timezone,
  updatedAt,
  updatedBy,
}: {
  loaded: boolean;
  notes: string | null;
  timezone: string;
  updatedAt: string | null;
  updatedBy: string | null;
}) {
  if (!loaded) {
    return (
      <p className="text-foreground">
        The notes could not be loaded. Reload the page to try again.
      </p>
    );
  }
  if (!notes) {
    return (
      <p className="text-foreground/80">No notes about this customer yet.</p>
    );
  }
  return (
    <div className="space-y-1">
      <p className="text-foreground break-words whitespace-pre-wrap">{notes}</p>
      {updatedAt ? (
        <p className="text-muted-foreground text-sm">
          Updated {formatDateTime(updatedAt, timezone)}
          {updatedBy ? ` by ${updatedBy}` : ""}
        </p>
      ) : null}
    </div>
  );
}

function NotesForm({
  customerName,
  formAction,
  hydrated,
  notes,
  onCancel,
  pending,
}: {
  customerName: string;
  formAction: (data: FormData) => void;
  hydrated: boolean;
  notes: string | null;
  onCancel: () => void;
  pending: boolean;
}) {
  const [length, setLength] = useState(notes?.length ?? 0);
  const fieldId = useId();
  const hintId = useId();
  const countId = useId();
  return (
    <form className="space-y-3" onSubmit={keepValuesOnSubmit(formAction)}>
      <div className="space-y-2">
        <Label htmlFor={fieldId}>Notes about {customerName}</Label>
        <Textarea
          aria-describedby={`${hintId} ${countId}`}
          defaultValue={notes ?? ""}
          id={fieldId}
          maxLength={NOTES_MAX}
          name="staffNotes"
          onChange={(event) => setLength(event.target.value.length)}
          rows={5}
        />
        <div className="flex flex-wrap justify-between gap-2 text-sm">
          <span className="text-muted-foreground" id={hintId}>
            Leave it empty to remove the notes.
          </span>
          <span className="text-muted-foreground tabular-nums" id={countId}>
            {length} of {NOTES_MAX}
          </span>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          className={PRIMARY_ACTION}
          disabled={pending || !hydrated}
          type="submit"
        >
          {pending ? "Saving…" : "Save notes"}
        </button>
        <button
          className={SECONDARY_ACTION}
          disabled={pending}
          onClick={onCancel}
          type="button"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Who a version came from, in words. */
function versionAuthor(version: BookingCustomerNoteVersion): string {
  if (version.source === "merge") {
    return "Joined from two customer records";
  }
  return version.changed_by_name
    ? `By ${version.changed_by_name}`
    : "By a team member";
}

/**
 * Every saved version, newest first, behind one disclosure so the card stays
 * short. A native <details>: it opens without script.
 */
function NotesHistory({
  timezone,
  versions,
}: {
  timezone: string;
  versions: BookingCustomerNoteVersion[] | null;
}) {
  if (versions === null) {
    return (
      <p className="text-muted-foreground text-sm">
        The history of these notes could not be loaded.
      </p>
    );
  }
  return (
    <details className="border-border border-t pt-2">
      <summary className="text-foreground inline-flex min-h-11 cursor-pointer items-center text-sm font-medium underline-offset-4 hover:underline">
        History (
        {versions.length >= HISTORY_LIMIT
          ? `latest ${HISTORY_LIMIT}`
          : versions.length}
        )
      </summary>
      {versions.length === 0 ? (
        <p className="text-foreground/80 text-sm">No changes saved yet.</p>
      ) : (
        <ol className="space-y-3 pt-1">
          {versions.map((version) => (
            <li
              className="border-border space-y-1 border-l-2 pl-3"
              key={`${version.changed_at}-${version.source}-${version.staff_notes ?? ""}`}
            >
              <p className="text-muted-foreground text-sm">
                {formatDateTime(version.changed_at, timezone)}.{" "}
                {versionAuthor(version)}
              </p>
              {version.staff_notes ? (
                <p className="text-foreground text-sm break-words whitespace-pre-wrap">
                  {version.staff_notes}
                </p>
              ) : (
                <p className="text-foreground/80 text-sm">Notes cleared.</p>
              )}
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}
