"use client";

import { useAviationmetCreateWarning } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useState } from "react";
import type {
  FieldErrors,
  WarningFormValues,
} from "@/lib/aviationmet/warnings";
import {
  actionErrorMessage,
  EMPTY_FORM,
  KINDS,
  PHENOMENA,
  TRENDS,
  toUtcInput,
  validateWarningForm,
} from "@/lib/aviationmet/warnings";

const SELECT_CLASS =
  "border-input bg-background h-9 rounded-md border px-2 text-sm";

function Field({
  children,
  error,
  hint,
  id,
  label,
}: {
  children: React.ReactNode;
  error?: string;
  hint?: string;
  id: string;
  label: string;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? (
        <p className="text-muted-foreground text-xs" id={`${id}-hint`}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p className="text-destructive text-xs" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function initialValues(now: Date): WarningFormValues {
  return {
    ...EMPTY_FORM,
    validFrom: toUtcInput(now),
    validTo: toUtcInput(new Date(now.getTime() + 3_600_000)),
  };
}

export function WarningForm({
  now,
  onCancel,
  onCreated,
  organisationId,
}: {
  now: () => Date;
  onCancel: () => void;
  onCreated: (id: string) => void;
  organisationId: string;
}) {
  const [values, setValues] = useState(() => initialValues(now()));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const create = useAviationmetCreateWarning();

  function set<K extends keyof WarningFormValues>(
    key: K,
    value: WarningFormValues[K]
  ) {
    setValues((current) => {
      const next = { ...current, [key]: value };
      if (key === "kind") {
        if (value === "wind_shear") next.phenomenon = "wind_shear";
        else if (current.phenomenon === "wind_shear") {
          next.phenomenon = "";
        }
      }
      return next;
    });
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    const result = validateWarningForm(values, now());
    setErrors(result.errors);
    if (!result.payload) return;
    create.mutate(
      {
        body: result.payload,
        headers: { "X-Barrels-Organisation": organisationId },
      },
      {
        onError: (error) => setFormError(actionErrorMessage(error)),
        onSuccess: (warning) => onCreated(warning.id),
      }
    );
  }

  const phenomena =
    values.kind === "wind_shear"
      ? (["wind_shear"] as const)
      : PHENOMENA.filter((value) => value !== "wind_shear");

  return (
    <form
      aria-label="Draft a warning"
      className="space-y-4"
      noValidate
      onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <Field error={errors.kind} id="w-kind" label="Kind">
          <select
            aria-describedby={errors.kind ? "w-kind-error" : undefined}
            aria-invalid={Boolean(errors.kind)}
            className={SELECT_CLASS}
            id="w-kind"
            onChange={(e) => set("kind", e.target.value)}
            value={values.kind}
          >
            {KINDS.map((kind) => (
              <option key={kind.value} value={kind.value}>
                {kind.label}
              </option>
            ))}
          </select>
        </Field>
        <Field
          error={errors.aerodrome}
          hint="Starts on MBIA; change it for another aerodrome."
          id="w-aerodrome"
          label="Aerodrome (ICAO)"
        >
          <Input
            aria-describedby={
              errors.aerodrome
                ? "w-aerodrome-hint w-aerodrome-error"
                : "w-aerodrome-hint"
            }
            aria-invalid={Boolean(errors.aerodrome)}
            className="w-28 uppercase"
            id="w-aerodrome"
            maxLength={4}
            onChange={(e) => set("aerodrome", e.target.value)}
            value={values.aerodrome}
          />
        </Field>
        <Field error={errors.phenomenon} id="w-phenomenon" label="Phenomenon">
          <select
            aria-describedby={
              errors.phenomenon ? "w-phenomenon-error" : undefined
            }
            aria-invalid={Boolean(errors.phenomenon)}
            aria-required
            className={SELECT_CLASS}
            id="w-phenomenon"
            onChange={(e) => set("phenomenon", e.target.value)}
            value={values.phenomenon}
          >
            {values.kind === "wind_shear" ? null : (
              <option value="">Choose…</option>
            )}
            {phenomena.map((value) => (
              <option key={value} value={value}>
                {value.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-4">
        <Field error={errors.windSpeed} id="w-speed" label="Wind speed (kt)">
          <Input
            aria-describedby={errors.windSpeed ? "w-speed-error" : undefined}
            aria-invalid={Boolean(errors.windSpeed)}
            className="w-24"
            id="w-speed"
            inputMode="numeric"
            onChange={(e) => set("windSpeed", e.target.value)}
            value={values.windSpeed}
          />
        </Field>
        <Field error={errors.gust} id="w-gust" label="Gust (kt)">
          <Input
            aria-describedby={errors.gust ? "w-gust-error" : undefined}
            aria-invalid={Boolean(errors.gust)}
            className="w-24"
            id="w-gust"
            inputMode="numeric"
            onChange={(e) => set("gust", e.target.value)}
            value={values.gust}
          />
        </Field>
        <Field
          error={errors.windDirection}
          id="w-direction"
          label="Direction (degrees)"
        >
          <Input
            aria-describedby={
              errors.windDirection ? "w-direction-error" : undefined
            }
            aria-invalid={Boolean(errors.windDirection)}
            className="w-24"
            id="w-direction"
            inputMode="numeric"
            onChange={(e) => set("windDirection", e.target.value)}
            value={values.windDirection}
          />
        </Field>
        <Field error={errors.runway} id="w-runway" label="Runway">
          <Input
            aria-describedby={errors.runway ? "w-runway-error" : undefined}
            aria-invalid={Boolean(errors.runway)}
            className="w-28"
            id="w-runway"
            onChange={(e) => set("runway", e.target.value)}
            value={values.runway}
          />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-4">
        <Field error={errors.trend} id="w-trend" label="Trend">
          <select
            aria-describedby={errors.trend ? "w-trend-error" : undefined}
            aria-invalid={Boolean(errors.trend)}
            aria-required
            className={SELECT_CLASS}
            id="w-trend"
            onChange={(e) => set("trend", e.target.value)}
            value={values.trend}
          >
            <option value="">Choose…</option>
            {TRENDS.map((trend) => (
              <option key={trend.value} value={trend.value}>
                {trend.label}
              </option>
            ))}
          </select>
        </Field>
        <div className="flex items-end gap-2 pb-2">
          <input
            checked={values.observed}
            id="w-observed"
            onChange={(e) => set("observed", e.target.checked)}
            type="checkbox"
          />
          <Label htmlFor="w-observed">Observed</Label>
        </div>
        <Field
          error={errors.validFrom}
          hint="UTC"
          id="w-from"
          label="Valid from"
        >
          <Input
            aria-describedby={errors.validFrom ? "w-from-error" : undefined}
            aria-invalid={Boolean(errors.validFrom)}
            id="w-from"
            onChange={(e) => set("validFrom", e.target.value)}
            type="datetime-local"
            value={values.validFrom}
          />
        </Field>
        <Field error={errors.validTo} hint="UTC" id="w-to" label="Valid to">
          <Input
            aria-describedby={errors.validTo ? "w-to-error" : undefined}
            aria-invalid={Boolean(errors.validTo)}
            id="w-to"
            onChange={(e) => set("validTo", e.target.value)}
            type="datetime-local"
            value={values.validTo}
          />
        </Field>
      </div>
      <Field
        error={errors.remarks}
        hint="Sent over AFTN: letters, digits, spaces and - ? : ( ) . , ' / + only."
        id="w-remarks"
        label="Remarks"
      >
        <Textarea
          aria-describedby={errors.remarks ? "w-remarks-error" : undefined}
          aria-invalid={Boolean(errors.remarks)}
          id="w-remarks"
          maxLength={300}
          onChange={(e) => set("remarks", e.target.value)}
          rows={2}
          value={values.remarks}
        />
      </Field>
      {formError ? (
        <p className="text-destructive text-sm" role="alert">
          {formError}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button disabled={create.isPending} type="submit">
          {create.isPending ? "Saving…" : "Save draft"}
        </Button>
        <Button onClick={onCancel} type="button" variant="outline">
          Close
        </Button>
      </div>
    </form>
  );
}
