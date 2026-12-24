import { MeTab as SharedMeTab } from "@barrelsgd/pwa-kit/components/me-tab";
import type { PunchOutbox } from "@barrelsgd/pwa-kit/lib/punch-outbox";
import { useMemo } from "react";
import { SECONDARY_BUTTON } from "@/components/buttons";
import { meSource } from "@/lib/me-source";
import type { JanitorSession, Person } from "@/lib/session";
import { clearPunchesOf } from "@/lib/use-punch-outbox";

interface MeTabProps {
  readonly busy: boolean;
  readonly onSignOut: () => void;
  /** The outbox made above the tabs (usePunchOutbox). */
  readonly outbox: PunchOutbox;
  readonly person: Person;
  readonly session: JanitorSession;
  /** Jobs still waiting to send; signing out drops them, so say so. */
  readonly waiting?: number;
}

/**
 * Me: the shared Me tab of every department app (packages/pwa-kit, #2890) above
 * who is signed in and Sign out. Queued clock-in punches wait in localStorage
 * under the signed-in person's id (no token), so closing the app does not lose
 * them (#3822). They are cleared on sign-out.
 */
export function MeTab({
  busy,
  onSignOut,
  outbox,
  person,
  session,
  waiting = 0,
}: MeTabProps) {
  const source = useMemo(() => meSource(session), [session]);

  function signOut() {
    outbox.clear();
    clearPunchesOf(person.id);
    onSignOut();
  }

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
      {waiting > 0 ? (
        <p className="text-pwa-bad text-lg" role="status">
          {waiting} waiting to send. Signing out deletes it. Wait for signal
          first.
        </p>
      ) : null}
      <button
        className={SECONDARY_BUTTON}
        disabled={busy}
        onClick={signOut}
        type="button"
      >
        {busy ? "Signing out…" : "Sign out"}
      </button>
    </section>
  );
}
