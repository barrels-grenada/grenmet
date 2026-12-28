"use client";

import type { SalesbusRoutePublic as Route } from "@barrelsgd/api-client";
import { DraftNotice } from "@barrelsgd/pwa-kit/components/draft-notice";
import type { DraftSlot } from "@barrelsgd/pwa-kit/lib/draft";
import { useKeepDraft } from "@barrelsgd/pwa-kit/lib/draft";
import { useRef, useState } from "react";
import { FIELD, PRIMARY_BUTTON } from "@/components/notice";
import type { RouteDraft } from "@/lib/drafts";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";

interface OfficeProps {
  readonly create: (input: {
    idempotencyKey: string;
    name: string;
    stops: string[];
  }) => Promise<
    | { readonly ok: true; readonly value: Route }
    | { readonly ok: false; readonly problem: Problem }
  >;
  readonly draft: DraftSlot<RouteDraft>;
  readonly onCreated: (route: Route) => void;
  readonly routes: Route[];
}

/** Routes: the existing ones, and a form to add one (a name, one stop per line). */
export function OfficeScreen({
  create,
  draft,
  onCreated,
  routes,
}: OfficeProps) {
  const [kept, setKept] = useState(() => draft.read());
  const [name, setName] = useState(kept?.name ?? "");
  const [stopsText, setStopsText] = useState(kept?.stopsText ?? "");
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // One key per attempt: a double tap, or a retry of the same entry, adds one route.
  const key = useRef(kept?.key ?? crypto.randomUUID());
  const inFlight = useRef(false);
  useKeepDraft(
    draft,
    name === "" && stopsText === ""
      ? null
      : { key: key.current, name, stopsText }
  );

  function startAgain() {
    key.current = crypto.randomUUID();
    setKept(null);
    setName("");
    setStopsText("");
  }

  async function submit() {
    if (inFlight.current) {
      return;
    }
    const stops = stopsText
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    if (name.trim() === "" || stops.length === 0) {
      setMessage("Give the route a name and at least one stop.");
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setMessage(null);
    const outcome = await create({
      idempotencyKey: key.current,
      name: name.trim(),
      stops,
    });
    inFlight.current = false;
    setSaving(false);
    if (!outcome.ok) {
      setMessage(
        outcome.problem.kind === "conflict"
          ? "A route with that name already exists."
          : problemMessage(outcome.problem)
      );
      return;
    }
    startAgain();
    onCreated(outcome.value);
  }

  return (
    <section className="flex flex-col gap-6 md:grid md:grid-cols-2 md:items-start">
      <div className="flex flex-col gap-3">
        <h2 className="text-2xl font-semibold tracking-tight">Routes</h2>
        {routes.length === 0 ? (
          <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
            No routes yet. Add the first one.
          </p>
        ) : (
          <ul className="divide-pwa-rule flex flex-col divide-y">
            {routes.map((route) => (
              <li className="py-3" key={route.id}>
                <p className="text-lg font-semibold break-words">
                  {route.name}
                </p>
                <p className="text-pwa-muted text-base">
                  {route.stops.map((stop) => stop.label).join(", ")}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <h3 className="text-xl font-semibold">New route</h3>
        {kept ? <DraftNotice onClear={startAgain} /> : null}
        <label className="flex flex-col gap-2 text-lg font-semibold">
          Route name
          <input
            className={FIELD}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
            value={name}
          />
        </label>
        <label className="flex flex-col gap-2 text-lg font-semibold">
          Stops, one per line, in driving order
          <textarea
            className={`${FIELD} min-h-40 py-3`}
            onChange={(event) => setStopsText(event.target.value)}
            value={stopsText}
          />
        </label>
        {message ? (
          <p
            className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg"
            role="alert"
          >
            {message}
          </p>
        ) : null}
        <button className={PRIMARY_BUTTON} disabled={saving} type="submit">
          {saving ? "Saving…" : "Add route"}
        </button>
      </form>
    </section>
  );
}
