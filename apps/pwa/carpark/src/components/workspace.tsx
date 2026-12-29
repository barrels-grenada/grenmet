"use client";

import type {
  CarparkFullness,
  CarparkStaffList,
  CarparkStaffView,
} from "@barrelsgd/api-client";
import {
  NoConnection,
  OfflineNotice,
} from "@barrelsgd/pwa-kit/components/no-connection";
import { Sheet } from "@barrelsgd/pwa-kit/components/sheet";
import { draftKeys, draftSlot } from "@barrelsgd/pwa-kit/lib/draft";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CardState } from "@/components/car-park-card";
import { CarParkCard } from "@/components/car-park-card";
import { CarParkForm, parseCarParkDraft } from "@/components/car-park-form";
import {
  Empty,
  Loading,
  ProblemNotice,
  SECONDARY_BUTTON,
} from "@/components/notice";
import type { Problem } from "@/lib/problems";
import type { BusinessChoice, CarParkDetails } from "@/lib/product-api";
import {
  APP_KEY,
  listCarParks,
  recordFullness,
  saveCarPark,
} from "@/lib/product-api";
import type { AppSession } from "@/lib/session";
import { browserLocalStorage } from "@/lib/session";
import type { HeardCarPark } from "@/lib/words";

/** Colleagues record too, and "10 minutes ago" moves on. */
const REFRESH_MS = 60_000;

/** The list, and when this phone heard each car park of it. */
type HeardList = Omit<CarparkStaffList, "car_parks"> & {
  readonly car_parks: readonly HeardCarPark[];
};

const heard = (park: CarparkStaffView): HeardCarPark => ({
  ...park,
  heardAt: Date.now(),
});

/** `existing: null`: a new car park. Kept while the sheet slides away. */
interface Editing {
  readonly existing: CarparkStaffView | null;
  readonly open: boolean;
}

/** Answers to the list that no second try changes. */
const REFUSED: ReadonlySet<Problem["kind"]> = new Set([
  "forbidden",
  "not-found",
]);

const CLOSED: Editing = { existing: null, open: false };

/** One business's car parks: how full each is, one tap to change it. */
export function Workspace({
  business,
  onSessionEnded,
  session,
}: {
  readonly business: BusinessChoice;
  readonly onSessionEnded: () => void;
  readonly session: AppSession;
}) {
  const [list, setList] = useState<HeardList | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [cards, setCards] = useState<Readonly<Record<string, CardState>>>({});
  const [editing, setEditing] = useState<Editing>(CLOSED);
  const [now, setNow] = useState(() => Date.now());
  // Goes up with every question and every change, so a list asked for before a
  // newer list, before a change or during one never puts an old answer back.
  const turn = useRef(0);
  // Taps on their way, and whether one of them failed or was answered too late: the
  // list is asked for again when the last is done, because a tap still on its way
  // would drop the answer.
  const taps = useRef(0);
  const askAgain = useRef(false);
  // The list as last shown, for an answer that arrives later.
  const shown = useRef(list);
  useEffect(() => {
    shown.current = list;
  }, [list]);

  const load = useCallback(async () => {
    turn.current += 1;
    const mine = turn.current;
    const outcome = await listCarParks(session, business.id);
    if (mine !== turn.current) {
      return;
    }
    setNow(Date.now());
    if (outcome.ok) {
      setProblem(null);
      setList({
        ...outcome.value,
        car_parks: outcome.value.car_parks.map(heard),
      });
      setCards((held) => withReason(held, outcome.value.car_parks));
    } else if (outcome.problem.kind === "session-ended") {
      onSessionEnded();
    } else {
      if (REFUSED.has(outcome.problem.kind)) {
        // The server says no for certain: what was read before is not theirs to see.
        setList(null);
      }
      setProblem(outcome.problem);
    }
  }, [session, business.id, onSessionEnded]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") {
        // Before the answer: a level that grew too old meanwhile goes at once.
        setNow(Date.now());
        void load();
      }
    };
    void load();
    const timer = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.removeEventListener("online", refresh);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  function setCard(id: string, state: CardState | null) {
    setCards(({ [id]: _, ...others }) =>
      state ? { ...others, [id]: state } : others
    );
  }

  async function record(park: HeardCarPark, level: CarparkFullness) {
    turn.current += 1;
    taps.current += 1;
    setCard(park.id, { kind: "saving", level });
    const outcome = await recordFullness(session, business.id, park, level);
    turn.current += 1;
    taps.current -= 1;
    setNow(Date.now());
    if (outcome.ok) {
      setCard(park.id, null);
      if (isOutdated(shown.current, outcome.value)) {
        askAgain.current = true;
      }
      setList((held) => held && withPark(held, outcome.value));
    } else if (outcome.problem.kind === "session-ended") {
      onSessionEnded();
      return;
    } else {
      setCard(park.id, {
        kind: "failed",
        problem: outcome.problem,
        about: outcome.problem.kind === "conflict" ? null : park,
      });
      // The answer may have been lost after it was saved, or the car park changed.
      askAgain.current = true;
    }
    if (askAgain.current && taps.current === 0) {
      askAgain.current = false;
      void load();
    }
  }

  // Only the form that asked: a slow save must not close one opened since.
  const closeForm = (opened: Editing) =>
    setEditing((held) => (held === opened ? { ...held, open: false } : held));

  async function save(
    details: CarParkDetails,
    opened: Editing
  ): Promise<Problem | null> {
    const outcome = await saveCarPark(
      session,
      business.id,
      details,
      opened.existing
    );
    if (outcome.ok) {
      closeForm(opened);
      turn.current += 1;
      setList((held) => held && withPark(held, outcome.value));
      void load();
      return null;
    }
    if (outcome.problem.kind === "session-ended") {
      onSessionEnded();
    } else {
      // The next opening of the form then starts from what is saved.
      void load();
    }
    return outcome.problem;
  }

  const { existing } = editing;
  const parkId = existing?.id;
  const revision = existing?.revision;
  const draft = useMemo(() => {
    const options = {
      app: APP_KEY,
      parse: parseCarParkDraft,
      scope: `${business.id}.${parkId ?? "new"}`,
      storage: browserLocalStorage(),
      userId: session.person()?.id ?? null,
    };
    const current = draftSlot(options);
    if (revision === undefined) {
      return current;
    }
    const legacy = draftSlot({
      ...options,
      scope: `${options.scope}.${revision}`,
    });
    return {
      read: () => current.read() ?? legacy.read(),
      write: (value: Parameters<typeof current.write>[0]) => {
        current.write(value);
        if (current.read()) {
          legacy.clear();
        }
      },
      clear: () => {
        current.clear();
        legacy.clear();
      },
    };
  }, [business.id, parkId, revision, session]);

  if (list === null) {
    if (problem?.kind === "no-signal") {
      const person = session.person()?.id;
      return (
        <NoConnection
          app="Parking"
          kept={draftKeys(browserLocalStorage(), APP_KEY, person).length > 0}
          onRetry={load}
        />
      );
    }
    return problem ? (
      <ProblemNotice onRetry={() => void load()} problem={problem} />
    ) : (
      <Loading what="the car parks" />
    );
  }
  return (
    <section className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold tracking-tight break-words">
        {business.name}
      </h1>
      <OfflineNotice />
      {problem ? (
        <>
          <p>This list may be out of date.</p>
          <ProblemNotice onRetry={() => void load()} problem={problem} />
        </>
      ) : null}
      {list.car_parks.length === 0 ? (
        <Empty>
          {list.can_create
            ? "There are no car parks yet. Add the first one."
            : "There are no car parks yet. Ask the person who manages parking to add one."}
        </Empty>
      ) : null}
      <div className="grid gap-4 md:grid-cols-2">
        {list.car_parks.map((park) => (
          <CarParkCard
            canRecord={list.can_record}
            key={park.id}
            now={now}
            onChange={
              list.can_update
                ? () => setEditing({ existing: park, open: true })
                : null
            }
            onRecord={(level) => void record(park, level)}
            park={park}
            state={cards[park.id] ?? null}
          />
        ))}
      </div>
      {list.can_create ? (
        <button
          className={SECONDARY_BUTTON}
          onClick={() => setEditing({ existing: null, open: true })}
          type="button"
        >
          Add a car park
        </button>
      ) : null}
      <Sheet
        onClose={() => closeForm(editing)}
        open={editing.open}
        title={existing ? "Change car park" : "Add a car park"}
      >
        <CarParkForm
          draft={draft}
          existing={existing}
          onSave={(details) => save(details, editing)}
        />
      </Sheet>
    </section>
  );
}

/** Ties each refusal to the car park as just read, so that its next change ends it. */
function withReason(
  cards: Readonly<Record<string, CardState>>,
  read: readonly CarparkStaffView[]
): Readonly<Record<string, CardState>> {
  const parks = new Map(read.map((park) => [park.id, park]));
  return Object.fromEntries(
    Object.entries(cards).map(([id, card]) => [
      id,
      card.kind === "failed" && card.about === null
        ? { ...card, about: parks.get(id) ?? null }
        : card,
    ])
  );
}

/**
 * Whether the list already holds this car park as it was later. Answers can overtake
 * each other: a change counts up `revision`, a record has the later time.
 */
function isOutdated(list: HeardList | null, saved: CarparkStaffView): boolean {
  const held = list?.car_parks.find((one) => one.id === saved.id);
  if (!held || held.revision !== saved.revision) {
    return held !== undefined && held.revision > saved.revision;
  }
  return recordedAt(held) > recordedAt(saved);
}

function recordedAt(park: CarparkStaffView): number {
  return park.recorded_at === null ? 0 : Date.parse(park.recorded_at);
}

/**
 * The list with this car park as just saved, at the end when it is new. The list
 * stays as it is when it already holds a later state.
 */
function withPark(list: HeardList, saved: CarparkStaffView): HeardList {
  if (isOutdated(list, saved)) {
    return list;
  }
  const park = heard(saved);
  const known = list.car_parks.some((one) => one.id === park.id);
  return {
    ...list,
    car_parks: known
      ? list.car_parks.map((one) => (one.id === park.id ? park : one))
      : [...list.car_parks, park],
  };
}
