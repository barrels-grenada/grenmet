import { MeTab as SharedMeTab } from "@barrelsgd/pwa-kit/components/me-tab";
import {
  useCounted,
  workWords,
} from "@barrelsgd/pwa-kit/components/shared-phone";
import type { PunchOutbox } from "@barrelsgd/pwa-kit/lib/punch-outbox";
import type { WorkOutbox } from "@barrelsgd/pwa-kit/lib/work-outbox";
import { useMemo } from "react";
import { SECONDARY_BUTTON } from "@/components/buttons";
import { countedFor } from "@/lib/counted";
import { meSource } from "@/lib/me-source";
import type { JanitorSession, Person } from "@/lib/session";
import type { CountedJob, WorkPayload } from "@/lib/work-queue";

interface MeTabProps {
  readonly busy: boolean;
  /** Told what the screen counted: signing out deletes that work and no other. */
  readonly onSignOut: (counted: readonly CountedJob[]) => unknown;
  /** The outbox made above the tabs (usePunchOutbox). */
  readonly outbox: PunchOutbox;
  readonly person: Person;
  /** The work queue: it may send while this tab is open. */
  readonly queue?: WorkOutbox<WorkPayload> | null;
  readonly session: JanitorSession;
}

/**
 * Me: the shared Me tab of every department app (packages/pwa-kit, #2890) above
 * who is signed in and Sign out. Queued clock-in punches wait in localStorage
 * under the signed-in person's id (no token), so closing the app does not lose
 * them (#3822). The app clears them on sign-out.
 */
export function MeTab({
  busy,
  onSignOut,
  outbox,
  person,
  queue,
  session,
}: MeTabProps) {
  const source = useMemo(() => meSource(session), [session]);

  const counted = useCounted(
    () => countedFor((owner) => owner === person.id, [person], queue),
    queue?.subscribe
  );

  return (
    <section aria-labelledby="me-title" className="flex flex-col gap-5 pb-6">
      <h2
        className="text-[1.75rem] leading-tight font-bold tracking-tight"
        id="me-title"
      >
        Me
      </h2>
      <dl className="bg-pwa-surface flex flex-col gap-3 rounded-xl p-4 text-lg">
        <div className="flex flex-col">
          <dt className="text-pwa-muted text-base">Name</dt>
          <dd className="font-semibold">{person.fullName || "Not set"}</dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-pwa-muted text-base">Email</dt>
          <dd className="font-semibold break-all">{person.email}</dd>
        </div>
      </dl>
      {/* No clock-in here: the HR clock refuses people with no HR employment.
          Cleaners clock in on their shift in the Today tab. No notices: the
          app's token cannot read them. */}
      <SharedMeTab
        clock={false}
        notices={false}
        outbox={outbox}
        source={source}
        text={{ title: "Work" }}
      />
      {counted.shown.length > 0 ? (
        <p className="text-pwa-bad text-lg" role="status">
          {workWords(counted.shown)} Signing out deletes it. Wait for signal
          first.
        </p>
      ) : null}
      <button
        className={SECONDARY_BUTTON}
        disabled={busy || counted.busy}
        onClick={() => void counted.press(onSignOut)}
        type="button"
      >
        {busy ? "Signing out…" : "Sign out"}
      </button>
    </section>
  );
}
