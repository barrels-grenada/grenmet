"use client";

import type {
  BudgetCurrency,
  PurchasePerson,
  PurchaseSettings,
} from "@barrelsgd/api-client";
import { useRef, useState, useSyncExternalStore } from "react";
import { FIELD, LINK } from "@/components/controls";
import { money } from "@/lib/purchase/inputs";
import { PurchaseActionForm } from "./action-form";

interface Row {
  backups: string[];
  key: number;
  minimum: string;
  name: string;
  signers: string[];
}
const blank: Row = {
  key: 0,
  name: "",
  minimum: "0.00",
  signers: [],
  backups: [],
};

const noop = () => () => undefined;

export function PolicyEditor({
  policy,
  currency,
  people,
  path,
}: {
  policy: PurchaseSettings | null;
  currency: BudgetCurrency;
  people: PurchasePerson[];
  path: string;
}) {
  const initial = policy?.levels.map((level, key) => ({
    key,
    name: level.name,
    minimum: money(level.minimum_minor),
    signers: level.signers,
    backups: level.backups ?? [],
  })) ?? [blank];
  const ready = useSyncExternalStore(
    noop,
    () => true,
    () => false
  );
  const [rows, setRows] = useState(initial);
  const nextKey = useRef(initial.length);
  const field = useRef<HTMLTextAreaElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  function update(next: Row[]) {
    setRows(next);
    if (!field.current) return;
    field.current.value = JSON.stringify(next);
    field.current.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function change(index: number, changes: Partial<Row>) {
    update(rows.map((row, i) => (i === index ? { ...row, ...changes } : row)));
  }
  return (
    <PurchaseActionForm
      action={`/api/org${path}/save`}
      back={`${path}?currency=${currency}`}
      disabled={!ready}
      label="Save approval levels"
      onRestore={() => {
        if (field.current) {
          try {
            const restored = JSON.parse(field.current.value) as Row[];
            setRows(
              restored.map((row) => ({ ...row, key: nextKey.current++ }))
            );
          } catch {
            setRows(initial);
          }
        }
      }}
      policy
    >
      <input name="currency" type="hidden" value={currency} />
      <input name="version" type="hidden" value={policy?.version ?? 0} />
      <textarea
        aria-label="Approval levels"
        className="hidden"
        defaultValue={JSON.stringify(initial)}
        name="levels"
        ref={field}
      />
      {/* Closed until the page works: what is typed before that would not be saved. */}
      <fieldset className="space-y-4" disabled={!ready}>
        <legend className="font-semibold">Levels in signing order</legend>
        <p>
          Start at zero. List the amounts in order from lowest to highest. Each
          level reached needs a signature.
        </p>
        {rows.map((row, index) => (
          <fieldset
            className="grid gap-3 rounded-md border p-4 sm:grid-cols-2"
            key={row.key}
          >
            <legend className="px-1 font-medium">Level {index + 1}</legend>
            <label>
              Level name
              <input
                className={FIELD}
                maxLength={200}
                onChange={(event) =>
                  change(index, { name: event.target.value })
                }
                required
                value={row.name}
              />
            </label>
            <label>
              From amount ({currency})
              <input
                className={FIELD}
                inputMode="decimal"
                maxLength={22}
                onChange={(event) =>
                  change(index, { minimum: event.target.value })
                }
                required
                value={row.minimum}
              />
            </label>
            {(["signers", "backups"] as const).map((kind) => (
              <fieldset className="min-w-0" key={kind}>
                <legend>{kind === "signers" ? "Signers" : "Backups"}</legend>
                {people.length ? (
                  people.map((person) => (
                    <label
                      className="flex min-h-11 items-center gap-2 wrap-anywhere"
                      key={person.id}
                    >
                      <input
                        checked={row[kind].includes(person.id)}
                        onChange={(event) =>
                          change(index, {
                            [kind]: event.target.checked
                              ? [...row[kind], person.id]
                              : row[kind].filter((id) => id !== person.id),
                          })
                        }
                        type="checkbox"
                      />
                      {person.name ?? `Name unknown (account ${person.id})`}
                    </label>
                  ))
                ) : (
                  <p>No eligible signers.</p>
                )}
                {row[kind]
                  .filter((id) => !people.some((person) => person.id === id))
                  .map((id) => (
                    <label
                      className="flex min-h-11 items-center gap-2 wrap-anywhere"
                      key={id}
                    >
                      <input
                        checked
                        onChange={() =>
                          change(index, {
                            [kind]: row[kind].filter(
                              (candidate) => candidate !== id
                            ),
                          })
                        }
                        type="checkbox"
                      />
                      No longer offered ({id})
                    </label>
                  ))}
              </fieldset>
            ))}
            {rows.length > 1 ? (
              <button
                className={`${LINK} justify-self-start`}
                onClick={() => {
                  update(rows.filter((_, i) => i !== index));
                  add.current?.focus();
                }}
                type="button"
              >
                Remove level {index + 1}
              </button>
            ) : null}
          </fieldset>
        ))}
        <button
          className={LINK}
          onClick={() =>
            update([
              ...rows,
              {
                ...blank,
                key: nextKey.current++,
                minimum: rows.at(-1)?.minimum ?? blank.minimum,
              },
            ])
          }
          ref={add}
          type="button"
        >
          Add level
        </button>
      </fieldset>
      <noscript>
        <p>Turn on scripts to change approval levels.</p>
      </noscript>
    </PurchaseActionForm>
  );
}
