"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { readPunchAccuracy } from "../lib/punch-location";
import type { PunchOutbox } from "../lib/punch-outbox";

/*
 * The Me tab every department phone app carries (ADR-0079 decision 2).
 * This package holds no API client, so the host app passes loaders that call
 * @barrelsgd/api-client and map the answer to the small display shapes below.
 * A loader the host leaves out means the API has no such endpoint yet, and the
 * section says so. Contractor workers never get a payslip section at all.
 */

export interface MeShift {
  ends: string;
  id: string;
  place: string;
  starts: string;
}
export interface MeLeave {
  balances: Array<{ label: string; days: number }>;
  requests: Array<{ id: string; label: string; status: string }>;
}
export interface MePayslip {
  id: string;
  period: string;
}
export interface MeNotice {
  body: string;
  id: string;
  title: string;
}
export interface MeWarning {
  detail: string;
  id: string;
  title: string;
}

export interface MeSource {
  loadLeave?: () => Promise<MeLeave>;
  loadNotices?: () => Promise<MeNotice[]>;
  loadPayslips?: () => Promise<MePayslip[]>;
  loadRoster?: () => Promise<MeShift[]>;
  loadWarnings?: () => Promise<MeWarning[]>;
  /** Contractors are not on payroll: no payslip screen. */
  workerKind: "employee" | "contractor";
}

export interface MeTabText {
  clockButton: string;
  clockHeading: string;
  clockToken: string;
  dismiss: string;
  empty: string;
  error: string;
  leaveHeading: string;
  loading: string;
  noticesHeading: string;
  offline: string;
  payslipsHeading: string;
  rejected: string;
  retry: string;
  rosterHeading: string;
  title: string;
  unavailable: string;
  waiting: string;
  warningsHeading: string;
}

export const DEFAULT_ME_TAB_TEXT: MeTabText = {
  title: "Me",
  clockHeading: "Clock in or out",
  clockToken: "Clock point code",
  clockButton: "Clock in or out",
  waiting: "Saved on this phone. It will be sent when you are back online.",
  rejected: "This punch was refused",
  dismiss: "Dismiss",
  offline: "No connection",
  rosterHeading: "My roster",
  leaveHeading: "Leave",
  payslipsHeading: "Payslips",
  noticesHeading: "Notices",
  warningsHeading: "Active warnings",
  loading: "Loading",
  empty: "Nothing to show",
  error: "Could not load this",
  retry: "Try again",
  unavailable: "Not available yet",
};

type Load<T> =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; data: T };

function useLoad<T>(loader: (() => Promise<T>) | undefined) {
  const [result, setResult] = useState<Load<T>>({ state: "loading" });
  // Each request gets a number; a replaced or unmounted request is ignored.
  const latest = useRef(0);
  const load = useCallback(() => {
    if (!loader) {
      return;
    }
    latest.current += 1;
    const id = latest.current;
    setResult({ state: "loading" });
    loader().then(
      (data) => id === latest.current && setResult({ state: "ready", data }),
      () => id === latest.current && setResult({ state: "error" })
    );
  }, [loader]);
  useEffect(() => {
    load();
    return () => {
      latest.current += 1;
    };
  }, [load]);
  return { result, retry: load };
}

const BUTTON =
  "bg-pwa-accent text-pwa-on-accent focus-visible:outline-pwa-text min-h-11 rounded-xl px-4 text-base font-semibold focus-visible:outline-2 focus-visible:outline-offset-2";
const PANEL =
  "border-pwa-rule bg-pwa-surface text-pwa-text rounded-xl border p-4";

function Section<T>({
  heading,
  loader,
  text,
  render,
}: {
  heading: string;
  loader: (() => Promise<T>) | undefined;
  text: MeTabText;
  render: (data: T) => React.ReactNode;
}) {
  const { result, retry } = useLoad(loader);
  let body: React.ReactNode;
  if (!loader) {
    body = <p className="text-pwa-muted">{text.unavailable}</p>;
  } else if (result.state === "loading") {
    body = <p className="text-pwa-muted">{text.loading}</p>;
  } else if (result.state === "error") {
    body = (
      <div role="alert">
        <p className="text-pwa-bad">{text.error}</p>
        <button className={BUTTON} onClick={retry} type="button">
          {text.retry}
        </button>
      </div>
    );
  } else {
    body = render(result.data);
  }
  return (
    <section aria-label={heading} className={PANEL}>
      <h2 className="text-lg font-semibold">{heading}</h2>
      {body}
    </section>
  );
}

function List({
  items,
  empty,
}: {
  items: Array<{ id: string; node: React.ReactNode }>;
  empty: string;
}) {
  if (items.length === 0) {
    return <p className="text-pwa-muted">{empty}</p>;
  }
  return (
    <ul className="divide-pwa-rule divide-y">
      {items.map((item) => (
        <li className="py-2" key={item.id}>
          {item.node}
        </li>
      ))}
    </ul>
  );
}

function useOnline(): boolean {
  return useSyncExternalStore(
    (notify) => {
      window.addEventListener("online", notify);
      window.addEventListener("offline", notify);
      return () => {
        window.removeEventListener("online", notify);
        window.removeEventListener("offline", notify);
      };
    },
    () => navigator.onLine,
    () => true
  );
}

function ClockSection({
  outbox,
  text,
}: {
  outbox: PunchOutbox;
  text: MeTabText;
}) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const punches = useSyncExternalStore(
    outbox.subscribe,
    outbox.list,
    outbox.list
  );

  async function punch() {
    if (busy || token.trim().length === 0) {
      return;
    }
    setBusy(true);
    try {
      const accuracyMeters = await readPunchAccuracy();
      await outbox.enqueue({ token: token.trim(), accuracyMeters });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={text.clockHeading} className={PANEL}>
      <h2 className="text-lg font-semibold">{text.clockHeading}</h2>
      <label className="mt-2 block text-base" htmlFor="me-clock-token">
        {text.clockToken}
      </label>
      <input
        autoComplete="off"
        className="border-pwa-rule bg-pwa-background text-pwa-text mt-1 min-h-11 w-full rounded-xl border px-3 text-base"
        id="me-clock-token"
        onChange={(event) => setToken(event.target.value)}
        value={token}
      />
      <button
        className={`${BUTTON} mt-3 w-full`}
        disabled={busy || token.trim().length === 0}
        onClick={() => void punch()}
        type="button"
      >
        {text.clockButton}
      </button>
      <ul aria-live="polite" className="mt-3 space-y-2">
        {punches.map((p) => (
          <li key={p.key}>
            {p.status === "pending" ? (
              <p className="text-pwa-muted">{text.waiting}</p>
            ) : (
              <div role="alert">
                <p className="text-pwa-bad">{text.rejected}</p>
                <button
                  className={BUTTON}
                  onClick={() => outbox.dismiss(p.key)}
                  type="button"
                >
                  {text.dismiss}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Replays queued punches on the `online` event while the component is mounted.
 * A host calls it above its tabs so a punch queued offline is still sent after
 * the person leaves the Me tab. Safe next to the Me tab's own replay.
 */
export function useOutboxReplay(outbox: PunchOutbox | null): void {
  useEffect(() => (outbox ? outbox.start() : undefined), [outbox]);
}

export function MeTab({
  source,
  outbox,
  text,
  clock = true,
  notices = true,
}: {
  source: MeSource;
  outbox: PunchOutbox;
  text?: Partial<MeTabText>;
  /** False hides clock-in, for a host whose people cannot clock in yet. */
  clock?: boolean;
  /** False leaves Notices out, for a host whose app token cannot read them. */
  notices?: boolean;
}) {
  const t = { ...DEFAULT_ME_TAB_TEXT, ...text };
  const online = useOnline();

  useEffect(() => outbox.start(), [outbox]);

  return (
    <div className="bg-pwa-background text-pwa-text space-y-4 p-4">
      <h1 className="text-xl font-semibold">{t.title}</h1>
      {online ? null : (
        <p
          className="bg-pwa-surface border-pwa-rule rounded-xl border p-3"
          role="status"
        >
          {t.offline}
        </p>
      )}
      {clock ? <ClockSection outbox={outbox} text={t} /> : null}
      <Section
        heading={t.warningsHeading}
        loader={source.loadWarnings}
        render={(items) => (
          <List
            empty={t.empty}
            items={items.map((w) => ({
              id: w.id,
              node: (
                <>
                  <p className="font-semibold">{w.title}</p>
                  <p className="text-pwa-muted">{w.detail}</p>
                </>
              ),
            }))}
          />
        )}
        text={t}
      />
      <Section
        heading={t.rosterHeading}
        loader={source.loadRoster}
        render={(items) => (
          <List
            empty={t.empty}
            items={items.map((s) => ({
              id: s.id,
              node: (
                <p>
                  {s.starts} to {s.ends}, {s.place}
                </p>
              ),
            }))}
          />
        )}
        text={t}
      />
      <Section
        heading={t.leaveHeading}
        loader={source.loadLeave}
        render={(leave) => (
          <List
            empty={t.empty}
            items={[
              ...leave.balances.map((b) => ({
                id: `balance-${b.label}`,
                node: (
                  <p>
                    {b.label}: {b.days}
                  </p>
                ),
              })),
              ...leave.requests.map((r) => ({
                id: `request-${r.id}`,
                node: (
                  <p>
                    {r.label}, {r.status}
                  </p>
                ),
              })),
            ]}
          />
        )}
        text={t}
      />
      {source.workerKind === "employee" ? (
        <Section
          heading={t.payslipsHeading}
          loader={source.loadPayslips}
          render={(items) => (
            <List
              empty={t.empty}
              items={items.map((p) => ({ id: p.id, node: <p>{p.period}</p> }))}
            />
          )}
          text={t}
        />
      ) : null}
      {notices ? (
        <Section
          heading={t.noticesHeading}
          loader={source.loadNotices}
          render={(items) => (
            <List
              empty={t.empty}
              items={items.map((n) => ({
                id: n.id,
                node: (
                  <>
                    <p className="font-semibold">{n.title}</p>
                    <p className="text-pwa-muted">{n.body}</p>
                  </>
                ),
              }))}
            />
          )}
          text={t}
        />
      ) : null}
    </div>
  );
}
