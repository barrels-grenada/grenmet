import type { MeNotice, MeWarning } from "@barrelsgd/pwa-kit/components/me-tab";
import { Sheet } from "@barrelsgd/pwa-kit/components/sheet";
import { useCallback, useEffect, useRef, useState } from "react";
import { Body, Button, CallTransport, ErrorLine, Title } from "@/components/ui";
import { waitingText } from "@/components/waiting-work";
import { loadNotices, loadWarnings } from "@/lib/me-source";
import type { Outcome } from "@/lib/problems";
import type { BusSession, Person } from "@/lib/session";
import type { Work } from "@/lib/use-work";

/**
 * Me: who is signed in, the bus of today, the number to call, notices and
 * weather warnings, and Sign out. The shared Me tab of the kit also shows
 * roster, leave and clock-in, which this app cannot fill yet; it would print
 * "Not available yet" twice, so Bus shows only what works.
 */
export function MeTab({
  busToday,
  busy,
  officePhone,
  onSignOut,
  person,
  session,
  work,
}: {
  readonly busToday: string | null;
  readonly busy: boolean;
  readonly officePhone: string | null;
  readonly onSignOut: () => void;
  /** Null while the phone has had no signal since the app was opened. */
  readonly person: Person | null;
  readonly session: BusSession;
  readonly work: Work;
}) {
  const [asking, setAsking] = useState(false);
  const waiting = waitingText(work.jobs);
  const facts = [
    ["Name", person?.fullName || (person ? "Not set" : "Shows with signal")],
    ["Email", person?.email ?? "Shows with signal"],
    ...(busToday ? [["Bus today", busToday]] : []),
  ] as const;
  return (
    <Body>
      <Title>Me</Title>
      <dl className="bg-pwa-surface flex flex-col gap-2.5 rounded-xl px-4 py-3.5">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt className="text-pwa-muted">{name}</dt>
            <dd className="text-lg leading-snug font-semibold wrap-anywhere">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <CallTransport phone={officePhone} />
      <News
        empty="None."
        failed="The notices could not be loaded"
        load={loadNotices}
        session={session}
        title="Notices"
      />
      <News
        empty="None in force."
        failed="The warnings could not be loaded. There may be one in force"
        load={loadWarnings}
        session={session}
        title="Weather warnings"
      />
      <div className="mt-auto flex flex-col gap-2.5 pt-4">
        {waiting ? (
          <ErrorLine>{waiting}. Signing out deletes it.</ErrorLine>
        ) : null}
        <Button
          disabled={busy}
          onPress={waiting ? () => setAsking(true) : onSignOut}
        >
          {busy ? "Signing out…" : "Sign out"}
        </Button>
      </div>
      <Sheet
        onClose={() => setAsking(false)}
        open={asking}
        title="Delete what is waiting?"
      >
        <p>
          {waiting}. If you sign out now, Transport never gets it. Wait for
          signal first.
        </p>
        <Button
          onPress={() => {
            setAsking(false);
            onSignOut();
          }}
        >
          Sign out and delete
        </Button>
        <Button look="primary" onPress={() => setAsking(false)}>
          Stay signed in
        </Button>
      </Sheet>
    </Body>
  );
}

function News({
  empty,
  failed,
  load,
  session,
  title,
}: {
  readonly empty: string;
  readonly failed: string;
  readonly load: (
    session: BusSession
  ) => Promise<Outcome<readonly (MeNotice | MeWarning)[]>>;
  readonly session: BusSession;
  readonly title: string;
}) {
  const [result, setResult] = useState<Outcome<
    readonly (MeNotice | MeWarning)[]
  > | null>(null);
  const latest = useRef(0);
  const ask = useCallback(async () => {
    latest.current += 1;
    const id = latest.current;
    setResult(null);
    const outcome = await load(session);
    if (id === latest.current) {
      setResult(outcome);
    }
  }, [load, session]);
  useEffect(() => {
    void ask();
    return () => {
      latest.current += 1;
    };
  }, [ask]);
  let body = <p className="text-pwa-muted">Loading…</p>;
  if (result?.ok) {
    body =
      result.value.length === 0 ? (
        <p>{empty}</p>
      ) : (
        <ul className="divide-pwa-rule border-pwa-rule divide-y border-y">
          {result.value.map((item) => (
            <li className="py-3 wrap-break-word" key={item.id}>
              <p className="text-lg leading-snug font-bold">{item.title}</p>
              <p className="text-pwa-muted">
                {"detail" in item ? item.detail : item.body}
              </p>
            </li>
          ))}
        </ul>
      );
  } else if (result) {
    body = (
      <div className="flex flex-col gap-2.5">
        <ErrorLine>{failed}.</ErrorLine>
        <Button label={`Try again: ${title}`} onPress={() => void ask()}>
          Try again
        </Button>
      </div>
    );
  }
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="text-lg leading-snug font-semibold">{title}</h2>
      {body}
    </section>
  );
}
