"use client";

import type { QcLimitsRead } from "@barrelsgd/api-client";
import { eregisterPutQcLimits } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useRouter } from "next/navigation";
import type { FormEvent } from "react";
import { useState } from "react";
import { useEregisterCan } from "@/components/wxproducts/eregister-access";
import { useAccountClient } from "@/lib/page-account-client";
import type { FieldKey, FormTexts } from "@/lib/qc-limits/form";
import { EMPTY_FORM, formFromRow, parseForm } from "@/lib/qc-limits/form";

const FIELDS: { help: string; key: FieldKey; label: string }[] = [
  { help: "Below this is flagged", key: "range_min", label: "Lowest value" },
  { help: "Above this is flagged", key: "range_max", label: "Highest value" },
  {
    help: "Largest change between two values",
    key: "max_step",
    label: "Largest step",
  },
  {
    help: "Step applies within this gap",
    key: "step_window_minutes",
    label: "Step window (minutes)",
  },
  {
    help: "Equal values in a row, at least 2",
    key: "stuck_count",
    label: "Stuck after",
  },
  {
    help: "Earlier values read, at least 3",
    key: "spike_window",
    label: "Spike window",
  },
  {
    help: "Deviations from the mean",
    key: "spike_sigma",
    label: "Spike deviation",
  },
];

type Status = "saved" | "forbidden" | "refused" | "error" | "saving" | null;

const MESSAGES: Record<Exclude<Status, "saving" | null>, string> = {
  error: "The limits could not be saved. Try again.",
  forbidden: "Your account cannot set the value-check limits.",
  refused:
    "The station is unknown or the limits were refused. Check the values.",
  saved: "Limits saved. A blank box switches that check off.",
};

/**
 * Sets the limits of one element (and optionally one station). The server
 * re-checks everything and the key; the form is hidden without the key. Needs
 * scripts: the tables beside it still read without them.
 */
export function QcLimitsForm({ limits }: { limits: QcLimitsRead[] }) {
  const can = useEregisterCan();
  const router = useRouter();
  const client = useAccountClient();
  const [form, setForm] = useState<FormTexts>(EMPTY_FORM);
  const [status, setStatus] = useState<Status>(null);
  const [problem, setProblem] = useState<string | null>(null);

  if (!can("eregister.qc_limits.set")) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parseForm(form);
    if (!parsed.ok) {
      setProblem(parsed.message);
      setStatus(null);
      return;
    }
    setProblem(null);
    setStatus("saving");
    try {
      const result = await eregisterPutQcLimits({
        body: parsed.body,
        client,
        path: { element: parsed.element },
        throwOnError: false,
      });
      if (result.data) {
        setStatus("saved");
        router.refresh();
        return;
      }
      const code = result.response?.status;
      // On a 422 the API may say which check does not suit the element.
      const error = result.error;
      const detail = error && "detail" in error ? error.detail : null;
      if (code === 403) setStatus("forbidden");
      else if (code === 422 && typeof detail === "string") {
        setProblem(detail);
        setStatus(null);
      } else setStatus(code === 404 || code === 422 ? "refused" : "error");
    } catch {
      setStatus("error");
    }
  }

  const message =
    problem ?? (status && status !== "saving" ? MESSAGES[status] : null);

  return (
    <section aria-labelledby="qc-form-heading" className="space-y-3">
      <h2 className="text-xl font-semibold" id="qc-form-heading">
        Set limits
      </h2>
      <form className="space-y-3 text-sm" onSubmit={submit}>
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex flex-col gap-1 text-xs">
            <label className="text-muted-foreground" htmlFor="qc-existing">
              Edit an existing row
            </label>
            <select
              className="h-9 rounded-md border px-2"
              id="qc-existing"
              onChange={(event) => {
                const row = limits[Number(event.target.value)];
                setForm(row ? formFromRow(row) : EMPTY_FORM);
                setStatus(null);
                setProblem(null);
              }}
            >
              <option value="">New row</option>
              {limits.map((row, index) => (
                <option
                  key={`${row.station_id ?? "*"}:${row.element}`}
                  value={index}
                >
                  {row.element} ({row.station_id ?? "all stations"})
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1 text-xs">
            <label className="text-muted-foreground" htmlFor="qc-element">
              Element
            </label>
            <Input
              className="h-9 w-44"
              id="qc-element"
              onChange={(event) =>
                setForm((c) => ({ ...c, element: event.target.value }))
              }
              placeholder="air_temperature"
              value={form.element}
            />
          </div>
          <div className="flex flex-col gap-1 text-xs">
            <label className="text-muted-foreground" htmlFor="qc-station">
              Station (blank: all stations)
            </label>
            <Input
              className="h-9 w-36"
              id="qc-station"
              onChange={(event) =>
                setForm((c) => ({ ...c, station_id: event.target.value }))
              }
              value={form.station_id}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-4">
          {FIELDS.map(({ help, key, label }) => (
            <div className="flex flex-col gap-1 text-xs" key={key}>
              <label className="text-muted-foreground" htmlFor={`qc-${key}`}>
                {label}
              </label>
              <Input
                aria-describedby={`qc-${key}-help`}
                className="h-9 w-32 font-mono"
                id={`qc-${key}`}
                inputMode="decimal"
                onChange={(event) =>
                  setForm((c) => ({ ...c, [key]: event.target.value }))
                }
                value={form[key]}
              />
              <span className="text-muted-foreground" id={`qc-${key}-help`}>
                {help}
              </span>
            </div>
          ))}
        </div>
        <Button disabled={status === "saving"} type="submit" variant="outline">
          {status === "saving" ? "Saving…" : "Save limits"}
        </Button>
        {message && (
          <p
            className="text-muted-foreground text-xs"
            role={status === "saved" ? "status" : "alert"}
          >
            {message}
          </p>
        )}
      </form>
    </section>
  );
}
