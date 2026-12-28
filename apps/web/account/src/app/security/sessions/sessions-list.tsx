"use client";
import type { SecuritySessionPublic } from "@barrelsgd/api-client";
import { useEffect, useState } from "react";
import { StatusBadge } from "@/components/settings-rows";
import { formatRelative } from "@/lib/security-format";
import { describeDevice } from "@/lib/user-agent";
import { loadSecurity, revokeSecuritySession } from "../actions";

const outlineButton =
  "rounded-lg border border-border px-3 py-1.5 font-medium text-foreground text-sm transition hover:bg-muted disabled:opacity-50";

/**
 * The current time, known only after the first browser render. Relative times
 * ("5 minutes ago") depend on it, so the server and the first client render
 * leave them out; reading Date.now() during render made the server HTML and
 * the browser disagree (React error 418).
 */
export function useMountedNow(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** Ends them one by one, and stops when somebody else is signed in here by now. */
async function endSessions(ids: readonly string[], account: string) {
  const revoked = new Set<string>();
  for (const id of ids) {
    try {
      const answer = await revokeSecuritySession(id, account);
      if (answer.status === "error") {
        return { refusal: answer.message, revoked };
      }
      revoked.add(id);
    } catch {
      // The caller says so; one stale session doesn't block the rest.
    }
  }
  return { refusal: null, revoked };
}

const NOT_CHECKED =
  "Nothing was signed out, because we couldn't check your devices. Load this page again, then try again.";
const NOT_POSSIBLE =
  "Nothing was signed out: signing out other devices isn't possible at the moment. Try again in a few minutes.";
const ON_THIS_DEVICE =
  "Nothing was signed out: that app belongs to this device's own sign-in.";

/** Whether the API says which sessions belong to this browser's sign-in. */
const isMarked = (sessions: readonly SecuritySessionPublic[]) =>
  sessions.every((item) => item.current_sign_in !== undefined);

export function SessionsList({
  account,
  currentSessionId,
  sessions: initialSessions,
}: {
  /** The account this page was drawn for. */
  account: string;
  currentSessionId: string;
  sessions: readonly SecuritySessionPublic[];
}) {
  const [sessions, setSessions] = useState(initialSessions);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const now = useMountedNow();
  // One sign-in opens every staff app, so ending one of this browser's ends this page's
  // own session too. An API from before the mark names only the session itself.
  const isThisDevice = (session: SecuritySessionPublic) =>
    session.id === currentSessionId || session.current_sign_in === true;
  // This page's session first, then the rest of this browser, then most recently used.
  const place = (session: SecuritySessionPublic) => {
    if (session.id === currentSessionId) return 0;
    return isThisDevice(session) ? 1 : 2;
  };
  const ordered = [...sessions].sort(
    (a, b) =>
      place(a) - place(b) || b.last_used_at.localeCompare(a.last_used_at)
  );
  const others = sessions.filter((session) => !isThisDevice(session));

  /** The list with the marks of this browser's sign-in: read again when it has none. */
  async function marked() {
    if (isMarked(sessions)) return sessions;
    const read = await loadSecurity(account).catch(() => null);
    if (read) setSessions(read.sessions);
    return read?.sessions ?? null;
  }

  /** Signs out one device, or without an id all the others. */
  async function signOut(id?: string) {
    const known = await marked();
    if (!known) {
      setNotice(NOT_CHECKED);
      return;
    }
    // Without the marks an app of this browser looks like another device.
    if (!isMarked(known)) {
      setNotice(NOT_POSSIBLE);
      return;
    }
    const here = known.filter(isThisDevice).map((item) => item.id);
    if (id !== undefined) {
      if (here.includes(id)) setNotice(ON_THIS_DEVICE);
      else await revoke([id], known);
      return;
    }
    const ids = known
      .map((item) => item.id)
      .filter((item) => !here.includes(item));
    if (ids.length > 0) await revoke(ids, known);
    else setNotice("No other device is signed in.");
  }

  async function revoke(
    ids: readonly string[],
    known: readonly SecuritySessionPublic[]
  ) {
    const { refusal, revoked } = await endSessions(ids, account);
    if (refusal) {
      setSessions((items) => items.filter((item) => !revoked.has(item.id)));
      setNotice(refusal);
      return;
    }
    // A staff app takes the rest of its sign-in with it, so the list is read again.
    const left = await loadSecurity(account).catch(() => null);
    if (left) {
      setSessions(left.sessions);
      // One that is gone went with its sign-in, unless a session is there that was not
      // before: an app that renews its sign-in gets a new one, and is still signed in.
      const renewed = left.sessions.some(
        (item) =>
          !(isThisDevice(item) || known.some(({ id }) => id === item.id))
      );
      for (const id of renewed ? [] : ids) {
        if (!left.sessions.some((item) => item.id === id)) revoked.add(id);
      }
    } else {
      setSessions((items) => items.filter((item) => !revoked.has(item.id)));
    }
    if (revoked.size === ids.length) {
      setNotice(
        ids.length === 1 ? "Device signed out." : "Other devices signed out."
      );
    } else {
      setNotice("Some devices couldn't be signed out. Try again.");
    }
  }

  const otherCount = others.length;
  const otherLabel = `Sign out the other ${otherCount} ${otherCount === 1 ? "device" : "devices"}`;

  return (
    <div className="space-y-4">
      {others.length > 0 ? (
        <div className="flex flex-col items-end gap-1">
          <button
            className={outlineButton}
            disabled={busy !== null}
            onClick={async () => {
              setBusy("others");
              await signOut();
              setBusy(null);
            }}
            type="button"
          >
            {busy === "others" ? "Signing out…" : otherLabel}
          </button>
          <p className="text-muted-foreground text-xs">
            Keeps this device signed in.
          </p>
        </div>
      ) : null}
      {isMarked(sessions) ? (
        <p className="text-muted-foreground text-sm">
          Signing out a staff app ends the whole sign-in on that device: its
          other staff apps are signed out too.
        </p>
      ) : null}
      <ul className="divide-border border-border divide-y border-y">
        {ordered.map((session) => {
          const device = describeDevice(session.user_agent);
          const isCurrent = session.id === currentSessionId;
          const here = isThisDevice(session);
          const lastActive =
            now === null ? null : formatRelative(session.last_used_at, now);
          const detail = [
            session.app_name,
            session.ip_address,
            isCurrent
              ? "Active now"
              : lastActive && `Last active ${lastActive}`,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li className="flex items-center gap-4 py-4" key={session.id}>
              <div className="min-w-0 flex-1">
                <p className="text-foreground flex flex-wrap items-center gap-2 text-sm font-medium">
                  {device.label}
                  {here ? (
                    <StatusBadge tone="on">This device</StatusBadge>
                  ) : null}
                </p>
                <p className="text-muted-foreground truncate text-sm">
                  {detail}
                </p>
              </div>
              {here ? null : (
                <button
                  // Names the device and its details so each button is unique
                  // to a screen reader user, not just "Sign out" nine times.
                  aria-label={`Sign out ${device.label}, ${detail}`}
                  className={outlineButton}
                  disabled={busy !== null}
                  onClick={async () => {
                    setBusy(session.id);
                    await signOut(session.id);
                    setBusy(null);
                  }}
                  type="button"
                >
                  Sign out
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {notice ? (
        <p className="text-muted-foreground text-sm" role="status">
          {notice}
        </p>
      ) : null}
      {sessions.length === 0 ? (
        <p className="text-muted-foreground text-sm">No active sessions.</p>
      ) : null}
    </div>
  );
}
