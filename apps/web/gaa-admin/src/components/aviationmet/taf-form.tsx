"use client";

import type { TafNextWindow, TafPublic } from "@barrelsgd/api-client";
import {
  useAviationmetCreateTaf,
  useAviationmetUpdateTaf,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { useState } from "react";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import type {
  ChangeValues,
  GroupErrors,
  GroupValues,
  TafFormErrors,
  TafFormValues,
  TafMode,
} from "@/lib/aviationmet/taf";
import {
  CHANGE_INDICATORS,
  EMPTY_CHANGE,
  EMPTY_TAF_FORM,
  MAX_CHANGES,
  tafActionError,
  validateTafForm,
  valuesFromTaf,
} from "@/lib/aviationmet/taf";
import { toUtcInput } from "@/lib/aviationmet/warnings";
import { useAccountClient } from "@/lib/page-account-client";

let uidCounter = 0;
function nextUid(): number {
  uidCounter += 1;
  return uidCounter;
}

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
      {hint ? <p className="text-muted-foreground text-xs">{hint}</p> : null}
      {error ? (
        <p className="text-destructive text-xs" id={`${id}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function TextField({
  className,
  error,
  hint,
  id,
  label,
  maxLength,
  onChange,
  readOnly,
  type,
  value,
}: {
  className?: string;
  error?: string;
  hint?: string;
  id: string;
  label: string;
  maxLength?: number;
  onChange: (value: string) => void;
  readOnly?: boolean;
  type?: string;
  value: string;
}) {
  return (
    <Field error={error} hint={hint} id={id} label={label}>
      <Input
        aria-describedby={error ? `${id}-error` : undefined}
        aria-invalid={Boolean(error)}
        className={className}
        id={id}
        maxLength={maxLength}
        onChange={(e) => onChange(e.target.value)}
        readOnly={readOnly}
        type={type}
        value={value}
      />
    </Field>
  );
}

function GroupFields({
  codeRules,
  errors,
  onChange,
  prefix,
  values,
}: {
  codeRules: boolean;
  errors: GroupErrors;
  onChange: (patch: Partial<GroupValues>) => void;
  prefix: string;
  values: GroupValues;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start gap-4">
        <TextField
          className="w-24"
          error={errors.direction}
          id={`${prefix}-dir`}
          label="Direction (degrees)"
          onChange={(direction) => onChange({ direction })}
          value={values.direction}
        />
        <TextField
          className="w-24"
          error={errors.speed}
          id={`${prefix}-speed`}
          label="Wind speed (kt)"
          onChange={(speed) => onChange({ speed })}
          value={values.speed}
        />
        <TextField
          className="w-24"
          error={errors.gust}
          id={`${prefix}-gust`}
          label="Gust (kt)"
          onChange={(gust) => onChange({ gust })}
          value={values.gust}
        />
        <TextField
          className="w-28"
          error={errors.visibility}
          id={`${prefix}-vis`}
          label="Visibility (m)"
          onChange={(visibility) => onChange({ visibility })}
          value={values.visibility}
        />
        <div className="space-y-1">
          <div className="flex items-center gap-2 pt-7">
            <input
              checked={values.cavok}
              id={`${prefix}-cavok`}
              onChange={(e) => onChange({ cavok: e.target.checked })}
              type="checkbox"
            />
            <Label htmlFor={`${prefix}-cavok`}>CAVOK</Label>
          </div>
          {errors.cavok ? (
            <p className="text-destructive text-xs" role="alert">
              {errors.cavok}
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-start gap-4">
        <TextField
          className="w-56"
          error={errors.weather}
          hint="Coded, up to three: -TSRA BR"
          id={`${prefix}-wx`}
          label="Weather"
          onChange={(weather) => onChange({ weather })}
          value={values.weather}
        />
        <TextField
          className="w-72"
          error={errors.clouds}
          hint={
            codeRules
              ? "Amount, height, type: SCT020 BKN030CB. Sky not visible: VV002"
              : "Amount, height, type: SCT020 BKN030CB"
          }
          id={`${prefix}-cloud`}
          label="Cloud"
          onChange={(clouds) => onChange({ clouds })}
          value={values.clouds}
        />
      </div>
      {errors.group ? (
        <p className="text-destructive text-xs" role="alert">
          {errors.group}
        </p>
      ) : null}
    </div>
  );
}

function ChangeFields({
  codeRules,
  errors,
  index,
  onChange,
  onRemove,
  values,
}: {
  codeRules: boolean;
  errors: GroupErrors;
  index: number;
  onChange: (patch: Partial<ChangeValues>) => void;
  onRemove: () => void;
  values: ChangeValues;
}) {
  const prefix = `c${index}`;
  return (
    <fieldset className="space-y-3 rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">
        Change group {index + 1}
      </legend>
      <div className="flex flex-wrap items-start gap-4">
        <Field error={errors.indicator} id={`${prefix}-ind`} label="Indicator">
          <select
            className={SELECT_CLASS}
            id={`${prefix}-ind`}
            onChange={(e) => onChange({ indicator: e.target.value })}
            value={values.indicator}
          >
            {CHANGE_INDICATORS.filter(
              (indicator) =>
                codeRules ||
                !indicator.endsWith(" TEMPO") ||
                indicator === values.indicator
            ).map((indicator) => (
              <option
                disabled={!codeRules && indicator.endsWith(" TEMPO")}
                key={indicator}
                value={indicator}
              >
                {indicator}
              </option>
            ))}
          </select>
        </Field>
        <TextField
          error={errors.fromTime}
          hint="UTC"
          id={`${prefix}-from`}
          label="From"
          onChange={(fromTime) => onChange({ fromTime })}
          type="datetime-local"
          value={values.fromTime}
        />
        <TextField
          error={errors.toTime}
          hint="UTC; none for FM"
          id={`${prefix}-to`}
          label="To"
          onChange={(toTime) => onChange({ toTime })}
          type="datetime-local"
          value={values.toTime}
        />
        <Button
          className="mt-6"
          onClick={onRemove}
          type="button"
          variant="outline"
        >
          Remove group {index + 1}
        </Button>
      </div>
      <GroupFields
        codeRules={codeRules}
        errors={errors}
        onChange={onChange}
        prefix={prefix}
        values={values}
      />
    </fieldset>
  );
}

interface TafFormProps {
  codeRules: boolean;
  /** A stored draft to edit; absent for a new TAF. */
  draft?: TafPublic;
  mode: TafMode;
  now: () => Date;
  onCancel: () => void;
  onSaved: (id: string) => void;
  organisationId: string;
  /** The next routine window, used to start a new TAF's validity. */
  window?: TafNextWindow;
}

function initialValues(props: TafFormProps): TafFormValues {
  if (props.draft) return valuesFromTaf(props.draft);
  return {
    ...EMPTY_TAF_FORM,
    validFrom: props.window
      ? toUtcInput(new Date(props.window.valid_from))
      : "",
    validTo: props.window ? toUtcInput(new Date(props.window.valid_to)) : "",
  };
}

export function TafForm(props: TafFormProps) {
  const { codeRules, draft, mode, now, onCancel, onSaved, organisationId } =
    props;
  const [values, setValues] = useState(() => initialValues(props));
  const [errors, setErrors] = useState<TafFormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const create = useAviationmetCreateTaf({
    client: { client: useAccountClient() },
  });
  const update = useAviationmetUpdateTaf({
    client: { client: useAccountClient() },
  });
  const pending = create.isPending || update.isPending;
  const rememberFocus = useKeepFocus(pending);
  const headers = { "X-Barrels-Organisation": organisationId };
  const amending = mode.kind === "amend";

  function patch(next: Partial<TafFormValues>) {
    setValues((current) => ({ ...current, ...next }));
  }
  function patchChange(index: number, change: Partial<ChangeValues>) {
    setValues((current) => ({
      ...current,
      changes: current.changes.map((item, i) =>
        i === index ? { ...item, ...change } : item
      ),
    }));
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    const result = validateTafForm(values, mode, now(), codeRules);
    setErrors(result.errors);
    if (!result.payload) return;
    rememberFocus();
    const options = {
      onError: (error: unknown) => setFormError(tafActionError(error)),
      onSuccess: (saved: TafPublic) => onSaved(saved.id),
    };
    if (draft) {
      update.mutate(
        { body: result.payload, headers, path: { taf_id: draft.id } },
        options
      );
    } else {
      create.mutate({ body: result.payload, headers }, options);
    }
  }

  return (
    <form
      aria-label={amending ? "Edit amendment" : "Draft a TAF"}
      className="space-y-4"
      noValidate
      onSubmit={submit}
    >
      <div className="flex flex-wrap items-start gap-4">
        <TextField
          className="w-28 uppercase"
          error={errors.aerodrome}
          id="taf-aerodrome"
          label="Aerodrome (ICAO)"
          maxLength={4}
          onChange={(aerodrome) => patch({ aerodrome })}
          readOnly={amending}
          value={values.aerodrome}
        />
        <TextField
          error={errors.validFrom}
          hint={
            amending
              ? "UTC"
              : "UTC; a routine TAF starts at 00, 06, 12 or 18Z and lasts 24 hours"
          }
          id="taf-from"
          label="Valid from"
          onChange={(validFrom) => patch({ validFrom })}
          type="datetime-local"
          value={values.validFrom}
        />
        <TextField
          error={errors.validTo}
          hint={amending ? "UTC; fixed to the end of the TAF it amends" : "UTC"}
          id="taf-to"
          label="Valid to"
          onChange={(validTo) => patch({ validTo })}
          readOnly={amending}
          type="datetime-local"
          value={values.validTo}
        />
      </div>

      <section aria-label="Base forecast" className="space-y-2">
        <h3 className="text-sm font-medium">Base forecast</h3>
        <GroupFields
          codeRules={codeRules}
          errors={errors.base ?? {}}
          onChange={(change) => patch({ base: { ...values.base, ...change } })}
          prefix="base"
          values={values.base}
        />
      </section>

      <section aria-label="Change groups" className="space-y-3">
        <h3 className="text-sm font-medium">Change groups</h3>
        {values.changes.map((change, index) => (
          <ChangeFields
            codeRules={codeRules}
            errors={errors.changes?.[index] ?? {}}
            index={index}
            key={change.uid ?? index}
            onChange={(next) => patchChange(index, next)}
            onRemove={() =>
              patch({
                changes: values.changes.filter((_, i) => i !== index),
              })
            }
            values={change}
          />
        ))}
        <Button
          disabled={values.changes.length >= MAX_CHANGES}
          onClick={() =>
            patch({
              changes: [
                ...values.changes,
                { ...EMPTY_CHANGE, uid: `new-${nextUid()}` },
              ],
            })
          }
          type="button"
          variant="outline"
        >
          Add change group
        </Button>
      </section>

      {formError ? (
        <p className="text-destructive text-sm" role="alert">
          {formError}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button disabled={pending} type="submit">
          {pending ? "Saving…" : "Save draft"}
        </Button>
        <Button onClick={onCancel} type="button" variant="outline">
          Close
        </Button>
      </div>
    </form>
  );
}
