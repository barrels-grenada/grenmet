import { useCallback, useEffect, useRef, useState } from "react";
import { observationTime } from "./eregister-time";
import { useWhoTypes } from "./eregister-who";

// What an observer typed and the register does not hold yet, kept in this browser: a
// lost connection, a reload or a closed tab must not cost the hour. It is only offered
// back. Nothing is saved, approved or sent from here.

const PREFIX = "eregister-typed:";
/**
 * A copy is not offered after this time, saved or not: the computer is shared. It goes
 * when anybody next opens the register in this browser.
 */
export const KEPT_HOURS = 24;
const KEPT_MS = KEPT_HOURS * 3_600_000;

/** What the form needs to go on where it stopped. */
export interface TypedForm {
  /** The hour the readings were taken for, when it is known. */
  readingsHour: string | null;
  /** The clock that gives the typed day its month and year. */
  typedAt: string;
  values: Record<string, string>;
}

/** A form as it is kept. */
interface TypedCopyText extends TypedForm {
  /** When somebody last typed in it. */
  lastTyped: string;
  /** Its account was signed in for all of the typing; else the person is asked. */
  mine: boolean;
}

export interface TypedEntry extends TypedCopyText {
  id: string;
  /** The observation time that the day and the hour stand for. */
  observedAt: Date;
}

/** The account is part of the name, so nobody is shown the entry of another one. */
const nameOf = (userId: string, id: string) => `${PREFIX}${userId}:${id}`;

const isDate = (value: unknown): value is string =>
  typeof value === "string" && !Number.isNaN(Date.parse(value));

/** The copy as it was written, or null when it is damaged or too old. */
function parse(text: string | null, now: number) {
  try {
    const { lastTyped, mine, readingsHour, typedAt, values } = JSON.parse(
      text ?? ""
    );
    if (!(isDate(lastTyped) && isDate(typedAt) && values)) return null;
    // Both ways: the clock of the computer may have been put right since.
    if (Math.abs(now - Date.parse(lastTyped)) > KEPT_MS) return null;
    return {
      lastTyped,
      mine: mine === true,
      readingsHour: isDate(readingsHour) ? readingsHour : null,
      typedAt,
      values: Object.fromEntries(
        Object.entries(values).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string"
        )
      ),
    };
  } catch {
    return null;
  }
}

/**
 * The entries kept for this account and not saved, the newest first. Old and damaged
 * ones go, also those of other accounts.
 */
export function readTyped(userId: string): TypedEntry[] {
  const own = nameOf(userId, "");
  const found: TypedEntry[] = [];
  try {
    for (const name of Object.keys(localStorage)) {
      if (!name.startsWith(PREFIX)) continue;
      const copy = parse(localStorage.getItem(name), Date.now());
      if (!copy) localStorage.removeItem(name);
      else if (name.startsWith(own)) {
        const { day, time_utc } = copy.values;
        found.push({
          ...copy,
          id: name.slice(own.length),
          observedAt: observationTime(day, time_utc, new Date(copy.typedAt)),
        });
      }
    }
  } catch {
    // Storage can be off: then nothing was kept either.
  }
  return found.sort((a, b) => b.lastTyped.localeCompare(a.lastTyped));
}

function isThere(name: string): boolean {
  try {
    return localStorage.getItem(name) !== null;
  } catch {
    return false;
  }
}

function store(name: string, copy: TypedCopyText): boolean {
  try {
    localStorage.setItem(name, JSON.stringify(copy));
    return true;
  } catch {
    if (holds(name, copy)) return true;
    // What was kept before is not what stands in the form: better none than an old one.
    drop(name);
    return false;
  }
}

/** Whether it is there already; at most, the person is asked whether they typed it. */
function holds(name: string, copy: TypedCopyText): boolean {
  try {
    const there = localStorage.getItem(name);
    return [copy, { ...copy, mine: false }].some(
      (one) => JSON.stringify(one) === there
    );
  } catch {
    return false;
  }
}

function drop(name: string) {
  try {
    localStorage.removeItem(name);
  } catch {
    // Storage can be off: then there is nothing to remove.
  }
}

const isSame = (one: TypedEntry, other: TypedEntry) =>
  JSON.stringify(one) === JSON.stringify(other);

/** Removes the entry as it was read; false when somebody typed in it since. */
function dropSame(userId: string, entry: TypedEntry): boolean {
  const now = readTyped(userId).find((one) => one.id === entry.id);
  if (now && !isSame(now, entry)) return false;
  drop(nameOf(userId, entry.id));
  return true;
}

/**
 * Whether what is typed is kept here; null while there is nothing to keep, or when
 * another tab took or removed the copy. "elsewhere": another account is signed in, so
 * nothing more is kept under the one of this page.
 */
export type TypedCopy = "elsewhere" | "failed" | "kept" | null;

/**
 * Keeps `form` while it holds readings that the register does not, and removes the
 * copy once it does. `form` is null when there is nothing to keep. Not `on`: nothing
 * is kept or offered, but a copy of before stays until its time is over, because a
 * switch that could not be read is off too.
 */
export function useTypedEntry(
  userId: string,
  form: TypedForm | null,
  {
    hour,
    on,
    refused,
    saved,
  }: {
    /** The observation time of the form. */
    hour: string;
    on: boolean;
    /** A write of this page was refused because another account is signed in. */
    refused: boolean;
    /** What the register took from this form last: it changes with a save. */
    saved: string | null;
  }
) {
  const { ask, doubtful, elsewhere, own, question, settle, touch, unsure } =
    useWhoTypes(userId, on, refused);
  const [id, setId] = useState(() => crypto.randomUUID() as string);
  const [copy, setCopy] = useState<TypedCopy>(null);
  const [offers, setOffers] = useState<TypedEntry[]>([]);
  // Copies that are not offered while it is not `on`.
  const [hidden, setHidden] = useState(false);
  const [gone, setGone] = useState(false);
  const [changed, setChanged] = useState<string | null>(null);
  // An offer belongs to one account, so the server is asked at each press.
  const [asking, setAsking] = useState(false);
  const [unanswered, setUnanswered] = useState(false);
  const lastTyped = useRef<string | null>(null);
  // The copies as they were before changes that may be of somebody else, the question
  // in which the form left the last of them, and what was saved by then.
  const before = useRef<string[]>([]);
  const left = useRef<{ question: number; saved: string | null } | null>(null);
  // The offered copy that this form goes on with. It stays until the form is kept
  // under its own name or the register took it: the storage can be full.
  const origin = useRef<{ entry: TypedEntry; saved: string | null } | null>(
    null
  );
  // The name of the copy that holds all typing so far. When it is gone, another tab
  // took or removed it, and only new typing is kept again.
  const written = useRef<string | null>(null);
  const text = on && form ? JSON.stringify(form) : null;
  const done = form === null;

  useEffect(() => {
    const name = nameOf(userId, id);
    // The changes turned out to be of this account, or a save took the hour. A copy of
    // another hour is still to be offered then.
    const took = done && left.current && saved && saved !== left.current.saved;
    if (before.current.length > 0 && (took || !doubtful)) {
      for (const one of readTyped(userId)) {
        if (!before.current.includes(one.id)) continue;
        if (took && one.observedAt.toISOString() !== hour) continue;
        drop(nameOf(userId, one.id));
      }
      before.current = [];
    }
    if (done) {
      drop(name);
      written.current = null;
    }
    if (done && origin.current && saved && saved !== origin.current.saved) {
      dropSame(userId, origin.current.entry);
      origin.current = null;
    }
    if (text !== null && elsewhere) {
      setCopy("elsewhere");
      return;
    }
    if (text === null || (written.current === name && !isThere(name))) {
      setCopy(null);
      return;
    }
    lastTyped.current ??= new Date().toISOString();
    const kept = store(name, {
      ...(JSON.parse(text) as TypedForm),
      lastTyped: lastTyped.current,
      mine: !doubtful,
    });
    if (kept && !doubtful && origin.current) {
      dropSame(userId, origin.current.entry);
      origin.current = null;
    }
    written.current = kept ? name : null;
    setCopy(kept ? "kept" : "failed");
  }, [done, doubtful, elsewhere, hour, id, saved, text, userId]);

  useEffect(() => {
    const read = () => {
      // Also when off: it removes the old ones.
      const others = readTyped(userId).filter((one) => one.id !== id);
      setOffers(on && done && !elsewhere ? others : []);
      setHidden(!on && others.length > 0);
      if (!isThere(nameOf(userId, id))) {
        setCopy((now) => (now === "kept" ? null : now));
      }
    };
    read();
    // Another tab typed, saved or removed one.
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, [done, elsewhere, id, on, userId]);

  /** Removes an entry, unless somebody typed in it since: then the newer one stays. */
  const removeHeld = useCallback(
    (entry: TypedEntry) => {
      if (!dropSame(userId, entry)) return;
      setOffers((all) => all.filter((one) => one.id !== entry.id));
    },
    [userId]
  );

  /**
   * Leaves this entry: its copy goes, and the next one gets its own. The copies of
   * before stay, and so does this one unless whoever leaves it typed it.
   */
  function start(next: string, sure: boolean, typed?: string) {
    const typedNow = left.current?.question === question();
    if (next !== id && (own || typedNow)) drop(nameOf(userId, id));
    // An offered copy that is still there stays: it can be removed where it is offered.
    origin.current = null;
    written.current = null;
    settle(sure);
    before.current = [];
    left.current = null;
    setGone(false);
    setChanged(null);
    lastTyped.current = typed ?? null;
    setId(next);
  }

  /** Whether this account is signed in at this moment: no answer is a no. */
  async function isOwn(): Promise<boolean> {
    setAsking(true);
    setUnanswered(false);
    const who = await ask();
    setAsking(false);
    setUnanswered(who === "unknown");
    return who === "own";
  }

  /**
   * The copy stays as it is, and the form goes on under a new one. Of the copies of
   * before, those go that say no more than this one and are as doubtful, but never the
   * first: later ones can hold the values of two people.
   */
  function leaveCopy() {
    const copies = readTyped(userId);
    const now = copies.find((one) => one.id === id);
    const there = before.current.filter((one) =>
      copies.some((copied) => copied.id === one)
    );
    before.current = there.filter((one, index) => {
      const old = copies.find((copied) => copied.id === one);
      const covered =
        index > 0 &&
        old &&
        now &&
        !(old.mine || now.mine) &&
        Object.entries(old.values).every(
          ([key, value]) => value === "" || now.values[key] === value
        );
      if (covered) drop(nameOf(userId, one));
      return !covered;
    });
    before.current.push(id);
    left.current = { question: question(), saved };
    setId(crypto.randomUUID());
  }

  return {
    copy,
    /** The entry that somebody asked for is no longer kept. */
    gone,
    /** It was changed in another tab, so it was not opened: the offer is the new one. */
    changed: offers.some((one) => one.id === changed),
    /** Something is kept that cannot be offered now. */
    hidden,
    offers,
    /** It is asked who is signed in, for an entry that was offered. */
    asking,
    /** That could not be answered, so nothing was done. */
    unanswered,
    /** Removes an offered entry for good, as it was when the button was pressed. */
    async remove(entry: TypedEntry) {
      if (await isOwn()) removeHeld(entry);
    },
    removeHeld,
    /** Somebody else may have typed in the form. */
    unsure: unsure && !done,
    startNew: () => start(crypto.randomUUID(), true),
    /**
     * The entry, to go on with; null when it is gone or was changed by now. The form
     * gets a name of its own: a tab that still has it open then keeps what is typed
     * there. The entry itself stays until the form is kept.
     * Nothing happens unless this account is signed in and the form is `still` free.
     */
    async takeUp(
      entry: TypedEntry,
      still: () => boolean
    ): Promise<TypedEntry | null> {
      setChanged(null);
      if (!((await isOwn()) && still())) return null;
      const now = readTyped(userId).find((one) => one.id === entry.id);
      if (!now) {
        setOffers((all) => all.filter((one) => one.id !== entry.id));
        setGone(true);
        return null;
      }
      // What was not on the screen is not opened, nor taken for this person's own.
      if (!isSame(now, entry)) {
        setOffers((all) => all.map((one) => (one.id === now.id ? now : one)));
        setChanged(now.id);
        return null;
      }
      // Its own account says that it typed it.
      start(crypto.randomUUID(), true, now.lastTyped);
      origin.current = { entry: now, saved };
      return now;
    },
    /** Called for each change that a person makes. */
    touch() {
      lastTyped.current = new Date().toISOString();
      written.current = null;
      if (!own && left.current?.question !== question()) leaveCopy();
      touch();
    },
  };
}
