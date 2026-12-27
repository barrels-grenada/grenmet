"use client";

import type {
  CarparkFullness,
  CarparkStaffList,
  CarparkStaffView,
} from "@barrelsgd/api-client";
import { Sheet } from "@barrelsgd/pwa-kit/components/sheet";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CardState } from "@/components/car-park-card";
import { CarParkCard } from "@/components/car-park-card";
import { CarParkForm } from "@/components/car-park-form";
import {
  Empty,
  Loading,
  ProblemNotice,
  SECONDARY_BUTTON,
} from "@/components/notice";
import type { Problem } from "@/lib/problems";
import type { BusinessChoice, CarParkDetails } from "@/lib/product-api";
import { listCarParks, recordFullness, saveCarPark } from "@/lib/product-api";
import type { AppSession } from "@/lib/session";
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
  // Taps on their way, and whether one of them failed: the list is asked for again
  // when the last is done, because a tap still on its way would drop the answer.
  const taps = useRef(0);
  const failedTap = useRef(false);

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
    } else if (outcome.problem.kind === "session-ended") {
      onSessionEnded();
    } else {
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
    return () => {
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
    const outcome = await recordFullness(session, business.id, park.id, level);
    turn.current += 1;
    taps.current -= 1;
    setNow(Date.now());
    if (outcome.ok) {
      setCard(park.id, null);
      setList((held) => held && withPark(held, outcome.value));
    } else if (outcome.problem.kind === "session-ended") {
      onSessionEnded();
      return;
    } else {
      setCard(park.id, {
        kind: "failed",
        problem: outcome.problem,
        recordedAt: park.recorded_at,
        revision: park.revision,
      });
      // The answer may have been lost after it was saved, or the car park changed.
      failedTap.current = true;
    }
    if (failedTap.current && taps.current === 0) {
      failedTap.current = false;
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

  if (list === null) {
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
        title={editing.existing ? "Change car park" : "Add a car park"}
      >
        <CarParkForm
          existing={editing.existing}
          onSave={(details) => save(details, editing)}
        />
      </Sheet>
    </section>
  );
}

/** The list with this car park as just saved, at the end when it is new. */
function withPark(list: HeardList, saved: CarparkStaffView): HeardList {
  const park = heard(saved);
  const known = list.car_parks.some((one) => one.id === park.id);
  return {
    ...list,
    car_parks: known
      ? list.car_parks.map((one) => (one.id === park.id ? park : one))
      : [...list.car_parks, park],
  };
}
