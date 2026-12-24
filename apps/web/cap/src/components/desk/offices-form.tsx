"use client";

import type { CapOfficeToTell } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { saveOfficesToTell } from "@/app/desk/settings/offices/actions";
import { DeskErrorNotice } from "@/components/desk/error-notice";
import { DISSEMINATION_CHANNEL_LABELS } from "@/lib/desk/dissemination";
import type { DeskError } from "@/lib/desk/errors";

/** The API's limit for the list. */
const MOST_OFFICES = 50;

interface Row {
  channel: string;
  id: number;
  name: string;
}

/** What to show when the server could not be reached at all. */
const NOT_REACHED: DeskError = {
  items: ["Your list is still here. Save it again."],
  kind: "unavailable",
  status: null,
  title: "The warning service did not answer.",
};

/**
 * The Met Office's own list of offices to tell of every warning. One save
 * replaces the whole list. Nothing is suggested: an empty list stays empty
 * until the Met Office fills it in.
 */
export function OfficesForm({
  initial,
}: {
  initial: readonly CapOfficeToTell[];
}) {
  const router = useRouter();
  const idPrefix = useId();
  const nextId = useRef(initial.length);
  // The list this change started from. The server refuses a save from an older one.
  const before = useRef(initial);
  const saveRef = useRef<HTMLButtonElement>(null);
  const focusSave = useRef(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const [rows, setRows] = useState<Row[]>(() =>
    initial.map((office, id) => ({ ...office, id }))
  );
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<DeskError | null>(null);
  const [message, setMessage] = useState("");

  // The fieldset is disabled while saving, which drops keyboard focus.
  useEffect(() => {
    if (pending || !focusSave.current) return;
    focusSave.current = false;
    saveRef.current?.focus();
  }, [pending]);

  function edit(next: Row[]) {
    setMessage("");
    setRows(next);
  }

  function change(id: number, part: Partial<Row>) {
    edit(rows.map((row) => (row.id === id ? { ...row, ...part } : row)));
  }

  function save() {
    setError(null);
    setMessage("");
    focusSave.current = true;
    startTransition(async () => {
      const result = await saveOfficesToTell(
        rows.map(({ channel, name }) => ({ channel, name })),
        before.current
      ).catch(() => ({ error: NOT_REACHED, ok: false }) as const);
      if (result.ok) {
        before.current = result.data.offices_to_tell ?? [];
        setMessage("The list is saved.");
        // Otherwise Back and Forward could bring the older list up again.
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <form
      aria-label="Offices to tell"
      className="bg-card space-y-4 rounded-lg border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) save();
      }}
    >
      <fieldset className="space-y-4" disabled={pending}>
        {rows.length === 0 ? (
          <p className="text-muted-foreground">No office is on the list.</p>
        ) : null}
        {rows.map((row, index) => (
          <div
            className="grid items-end gap-3 border-b pb-4 sm:grid-cols-[minmax(0,1fr)_14rem_auto]"
            key={row.id}
          >
            <div className="space-y-2">
              <Label htmlFor={`${idPrefix}-name-${row.id}`}>
                Office {index + 1}
              </Label>
              <Input
                className="h-11 text-base"
                id={`${idPrefix}-name-${row.id}`}
                maxLength={200}
                onChange={(event) =>
                  change(row.id, { name: event.target.value })
                }
                required
                value={row.name}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor={`${idPrefix}-channel-${row.id}`}>
                Usual channel for office {index + 1}
              </Label>
              <NativeSelect
                className="w-full [&_select]:h-11 [&_select]:text-base"
                id={`${idPrefix}-channel-${row.id}`}
                onChange={(event) =>
                  change(row.id, { channel: event.target.value })
                }
                required
                value={row.channel}
              >
                <NativeSelectOption value="">
                  Choose a channel
                </NativeSelectOption>
                {Object.entries(DISSEMINATION_CHANNEL_LABELS).map(
                  ([value, label]) => (
                    <NativeSelectOption key={value} value={value}>
                      {label}
                    </NativeSelectOption>
                  )
                )}
              </NativeSelect>
            </div>
            <Button
              aria-label={`Remove office ${index + 1}${row.name ? `, ${row.name}` : ""}`}
              className="min-h-11"
              onClick={() => {
                edit(rows.filter((other) => other.id !== row.id));
                addRef.current?.focus();
              }}
              type="button"
              variant="outline"
            >
              Remove
            </Button>
          </div>
        ))}
        <div className="flex flex-wrap gap-3">
          <Button
            className="min-h-11"
            disabled={rows.length >= MOST_OFFICES}
            onClick={() => {
              const id = nextId.current;
              nextId.current += 1;
              edit([...rows, { channel: "", id, name: "" }]);
            }}
            ref={addRef}
            type="button"
            variant="outline"
          >
            Add an office
          </Button>
          <Button className="min-h-11" ref={saveRef} type="submit">
            {pending ? "Saving…" : "Save the list"}
          </Button>
        </div>
      </fieldset>
      <DeskErrorNotice error={error} />
      <p className="text-body-sm" role="status">
        {message}
      </p>
    </form>
  );
}
