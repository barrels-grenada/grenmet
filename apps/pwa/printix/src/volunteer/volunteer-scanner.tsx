import type {
  ScanResult as ServerResult,
  VolunteerSession,
} from "@barrelsgd/api-client";
import {
  BarcodeCamera,
  type BarcodeCameraText,
} from "@barrelsgd/pwa-kit/components/barcode-camera";
import { createSoundPlayer, vibrate } from "@barrelsgd/pwa-kit/lib/feedback";
import {
  createScanEngine,
  type ScanResult,
} from "@barrelsgd/pwa-kit/lib/scan-engine";
import { createScanQueue } from "@barrelsgd/pwa-kit/lib/scan-queue";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { browserLocalStorage } from "@/organiser/session";
import {
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  FIELD,
  NOTE,
} from "@/organiser/styles";
import {
  loadList,
  type SavedList,
  saveList,
  wipeVolunteerData,
} from "@/volunteer/list-store";
import {
  type Credential,
  fetchTicketList,
  type SyncProblem,
  searchGuests,
  sendScans,
} from "@/volunteer/sync-api";

const SYNC_EVERY_MS = 30_000;
const SYNC_BATCH = 500;
const SAME_READ_MS = 3000;
const MIN_SEARCH = 3;
const BASE64_BLOCK = 4;

const CAMERA_TEXT: BarcodeCameraText = {
  hint: "Hold the guest's ticket inside the frame.",
  insecure: "The camera only works on a secure (https) address.",
  privacy: "Nothing leaves this phone until it syncs.",
  region: "Ticket scanner",
  start: "Start scanning",
  video: "Camera view for reading a ticket",
};

const VERDICT: Record<ScanResult["kind"], { good: boolean; text: string }> = {
  valid: { good: true, text: "Let them in" },
  "already-seen": { good: false, text: "Already used" },
  "wrong-job": { good: false, text: "Ticket for another event" },
  unknown: { good: false, text: "Not a valid ticket" },
  "queue-full": { good: false, text: "Phone is full: sync now" },
};

/** The key the API sends as unpadded URL-safe base64, as bytes; null if unusable. */
function decodeKey(value: string): Uint8Array | null {
  try {
    const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
    const padded = base64.padEnd(
      Math.ceil(base64.length / BASE64_BLOCK) * BASE64_BLOCK,
      "="
    );
    return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

interface VolunteerScannerProps {
  readonly credential: Credential;
  /** The link ended or belongs to another phone; the screen above says so. */
  readonly onStopped: (problem: "gone" | "other-device") => void;
  readonly session: VolunteerSession;
}

/**
 * Scanning for a volunteer: the shared scan engine checks each read on the phone
 * (no signal needed), a queue keeps scans across reloads, and a sync sends them to
 * the same door ledger the staff phones use. A taken-back link answers 410 on the
 * next sync and the phone clears everything it holds.
 */
export function VolunteerScanner({
  credential,
  session,
  onStopped,
}: VolunteerScannerProps) {
  const storage = useMemo(() => browserLocalStorage(), []);
  const sound = useMemo(() => createSoundPlayer(), []);
  const list = useRef<SavedList>(loadList(storage, session.job_id));
  const lastRead = useRef({ at: 0, value: "" });
  const syncing = useRef(false);
  const [waiting, setWaiting] = useState(0);
  const [verdict, setVerdict] = useState<ScanResult | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const queue = useMemo(
    () =>
      createScanQueue({ jobId: session.job_id, storage: storage ?? memory() }),
    [session.job_id, storage]
  );
  const engine = useMemo(() => {
    const key = decodeKey(session.verification_key);
    if (key === null) {
      return null;
    }
    return createScanEngine({
      format: {
        prefix: session.token_format.prefix,
        purpose: session.token_format.purpose,
        tagBytes: session.token_format.tag_bytes,
      },
      jobId: session.job_id,
      key,
      lookup: (code) => {
        const entry = list.current.entries[code];
        return entry
          ? {
              jobId: session.job_id,
              seenAt: entry.admitted ? "admitted" : null,
            }
          : null;
      },
      queue,
    });
  }, [queue, session]);

  const persist = useCallback(() => {
    saveList(storage, list.current);
  }, [storage]);

  const stop = useCallback(
    (problem: SyncProblem) => {
      if (problem === "gone") {
        queue.clear();
        wipeVolunteerData(storage);
        list.current = { jobId: session.job_id, entries: {} };
        setWaiting(0);
        onStopped("gone");
      } else if (problem === "other-device") {
        onStopped("other-device");
      } else if (problem === "no-signal") {
        setNote(
          "No signal. Scans are saved and will send when you are back online."
        );
      } else if (problem === "rate-limited") {
        setNote("Too many people are syncing. It will try again shortly.");
      } else {
        setNote("Sync did not work. It will try again shortly.");
      }
    },
    [onStopped, queue, session.job_id, storage]
  );

  const syncNow = useCallback(async () => {
    if (syncing.current) {
      return;
    }
    syncing.current = true;
    try {
      // Send every queued scan, batch by batch, before the list call: a 410 on the
      // list (job ended) must not clear scans that were never uploaded.
      let batch = queue.list().slice(0, SYNC_BATCH);
      while (batch.length > 0) {
        const sent = await sendScans(
          credential,
          batch.map((scan) => ({
            client_id: scan.ref,
            value: list.current.entries[scan.code]?.token ?? scan.code,
            scanned_at: scan.scannedAt,
          }))
        );
        if (!sent.ok) {
          stop(sent.problem);
          return;
        }
        const before = queue.list().length;
        applyResults(batch, sent.data);
        if (queue.list().length >= before) {
          break;
        }
        batch = queue.list().slice(0, SYNC_BATCH);
      }
      const fresh = await fetchTicketList(credential);
      if (!fresh.ok) {
        stop(fresh.problem);
        return;
      }
      const entries: SavedList["entries"] = {};
      for (const ticket of fresh.data.tickets) {
        entries[ticket.code] = {
          admitted: ticket.admitted,
          token: ticket.token,
        };
      }
      list.current = { jobId: session.job_id, entries };
      persist();
      setNote(null);
    } finally {
      syncing.current = false;
    }

    function applyResults(
      batch: readonly { code: string; ref: string }[],
      results: readonly ServerResult[]
    ) {
      const byRef = new Map(batch.map((scan) => [scan.ref, scan.code]));
      const done: string[] = [];
      for (const result of results) {
        const code = byRef.get(result.client_id);
        if (code === undefined) {
          continue;
        }
        done.push(result.client_id);
        const entry = list.current.entries[code];
        if (entry && result.outcome !== "refused") {
          list.current.entries[code] = { ...entry, admitted: true };
        }
      }
      queue.remove(done);
      setWaiting(queue.list().length);
      persist();
    }
  }, [credential, persist, queue, session.job_id, stop]);

  useEffect(() => {
    setWaiting(queue.list().length);
    syncNow().catch(() => undefined);
    const timer = setInterval(() => {
      syncNow().catch(() => undefined);
    }, SYNC_EVERY_MS);
    const onOnline = () => {
      syncNow().catch(() => undefined);
    };
    window.addEventListener("online", onOnline);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", onOnline);
    };
  }, [queue, syncNow]);

  const take = useCallback(
    async (raw: string) => {
      if (engine === null) {
        setNote(
          "This phone could not read the link's key. Ask for a new link."
        );
        return;
      }
      const result = await engine.scan(raw);
      setVerdict(result);
      const good = result.kind === "valid";
      sound.play(good ? "success" : "failure");
      vibrate(good ? "success" : "failure");
      setWaiting(queue.list().length);
    },
    [engine, queue, sound]
  );

  const handleRead = useCallback(
    (value: string) => {
      const now = Date.now();
      const last = lastRead.current;
      if (last.value === value && now - last.at < SAME_READ_MS) {
        lastRead.current = { at: now, value };
        return;
      }
      lastRead.current = { at: now, value };
      take(value).catch(() => undefined);
    },
    [take]
  );

  return (
    <section className="flex flex-col gap-4">
      <p className="text-lg font-semibold break-words">{session.event_title}</p>
      <BarcodeCamera
        onRead={handleRead}
        onStart={() => sound.unlock()}
        text={CAMERA_TEXT}
      />
      {verdict === null ? null : (
        <p
          className={
            VERDICT[verdict.kind].good
              ? "bg-px-green text-px-ink rounded-2xl px-4 py-3 text-lg font-semibold"
              : "bg-px-stop text-px-paper rounded-2xl px-4 py-3 text-lg font-semibold"
          }
          role="status"
        >
          {VERDICT[verdict.kind].text}
        </p>
      )}
      <p className={NOTE} role="status">
        {waiting === 0
          ? "All scans sent."
          : `${waiting} scan${waiting === 1 ? "" : "s"} waiting to send.`}
      </p>
      {note === null ? null : (
        <p className={NOTE} role="status">
          {note}
        </p>
      )}
      <button
        className={BUTTON_SECONDARY}
        onClick={() => {
          syncNow().catch(() => undefined);
        }}
        type="button"
      >
        Sync now
      </button>
      <GuestSearch
        credential={credential}
        onAdmit={(token, code, admitted) => {
          if (!list.current.entries[code]) {
            list.current.entries[code] = { admitted, token };
            persist();
          }
          take(token).catch(() => undefined);
        }}
        onProblem={stop}
      />
    </section>
  );
}

/** A throwaway storage for a phone that blocks localStorage: scans live for this page. */
function memory() {
  const held = new Map<string, string>();
  return {
    getItem: (key: string) => held.get(key) ?? null,
    removeItem: (key: string) => {
      held.delete(key);
    },
    setItem: (key: string, value: string) => {
      held.set(key, value);
    },
  };
}

interface Found {
  readonly admitted: boolean;
  readonly code: string;
  readonly name: string;
  readonly token: string;
}

function GuestSearch({
  credential,
  onAdmit,
  onProblem,
}: {
  readonly credential: Credential;
  readonly onAdmit: (token: string, code: string, admitted: boolean) => void;
  readonly onProblem: (problem: SyncProblem) => void;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<readonly Found[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function search() {
    const text = query.trim();
    if (text.length < MIN_SEARCH) {
      setMessage(`Type at least ${MIN_SEARCH} letters of the name.`);
      return;
    }
    setBusy(true);
    setMessage(null);
    const outcome = await searchGuests(credential, text);
    setBusy(false);
    if (!outcome.ok) {
      if (outcome.problem === "no-signal") {
        setMessage("Searching needs signal. You can still scan tickets.");
        return;
      }
      if (outcome.problem === "failed" || outcome.problem === "rate-limited") {
        setMessage("Search did not work. Try again in a moment.");
        return;
      }
      onProblem(outcome.problem);
      return;
    }
    setFound(outcome.data.results);
    setMore(outcome.data.truncated);
  }

  return (
    <section aria-label="Find a guest" className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">Find a guest</h2>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          search().catch(() => undefined);
        }}
      >
        <input
          aria-label="Guest name"
          autoComplete="off"
          className={FIELD}
          onChange={(event) => setQuery(event.target.value)}
          value={query}
        />
        <button className={BUTTON_PRIMARY} disabled={busy} type="submit">
          Search
        </button>
      </form>
      {message === null ? null : <p className={NOTE}>{message}</p>}
      {found?.length === 0 ? <p className={NOTE}>No guest found.</p> : null}
      <ul className="flex flex-col gap-2">
        {found?.map((guest) => (
          <li
            className="bg-px-surface flex items-center justify-between gap-3 rounded-2xl px-4 py-3"
            key={guest.code}
          >
            <span className="break-words">{guest.name}</span>
            {guest.admitted ? (
              <span className="text-px-muted">Already in</span>
            ) : (
              <button
                className={BUTTON_PRIMARY}
                onClick={() => onAdmit(guest.token, guest.code, guest.admitted)}
                type="button"
              >
                Let in
              </button>
            )}
          </li>
        ))}
      </ul>
      {more ? (
        <p className={NOTE}>More guests match. Type more of the name.</p>
      ) : null}
    </section>
  );
}
