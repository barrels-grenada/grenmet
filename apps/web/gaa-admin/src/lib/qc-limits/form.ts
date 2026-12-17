import type { QcLimitsRead, QcLimitsUpdate } from "@barrelsgd/api-client";

/** The same bounds the API enforces (`schemas.py`); the server stays the judge. */
export const BOUNDS = {
  maxSigma: 20,
  maxSpikeWindow: 200,
  maxStuckCount: 48,
  maxWindowMinutes: 1440,
  value: 1_000_000,
} as const;

export const FIELD_KEYS = [
  "range_min",
  "range_max",
  "max_step",
  "step_window_minutes",
  "stuck_count",
  "spike_window",
  "spike_sigma",
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];
export type FormTexts = Record<FieldKey, string> & {
  element: string;
  station_id: string;
};

export const EMPTY_FORM: FormTexts = {
  element: "",
  max_step: "",
  range_max: "",
  range_min: "",
  spike_sigma: "",
  spike_window: "",
  station_id: "",
  step_window_minutes: "",
  stuck_count: "",
};

const ELEMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

/** Form texts for an existing row, so it can be edited in place. */
export function formFromRow(row: QcLimitsRead): FormTexts {
  const text = (value: number | null | undefined) =>
    value === null || value === undefined ? "" : String(value);
  return {
    element: row.element,
    max_step: text(row.max_step),
    range_max: text(row.range_max),
    range_min: text(row.range_min),
    spike_sigma: text(row.spike_sigma),
    spike_window: text(row.spike_window),
    station_id: row.station_id ?? "",
    step_window_minutes: text(row.step_window_minutes),
    stuck_count: text(row.stuck_count),
  };
}

function num(text: string): number | null | "bad" {
  const value = text.trim();
  if (value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : "bad";
}

export type ParsedForm =
  | { body: QcLimitsUpdate; element: string; ok: true }
  | { message: string; ok: false };

/** Checks what the API checks, so a mistake shows before the round trip. */
export function parseForm(form: FormTexts): ParsedForm {
  const element = form.element.trim();
  if (!ELEMENT.test(element)) {
    return {
      message: "Enter an element name such as air_temperature.",
      ok: false,
    };
  }
  const values = {} as Record<FieldKey, number | null>;
  for (const key of FIELD_KEYS) {
    const parsed = num(form[key]);
    if (parsed === "bad") {
      return { message: "Enter numbers only, or leave blank.", ok: false };
    }
    values[key] = parsed;
  }
  const problem = problemWith(values);
  if (problem) return { message: problem, ok: false };
  const station = form.station_id.trim();
  return {
    body: { ...values, station_id: station === "" ? null : station },
    element,
    ok: true,
  };
}

function badInt(value: number | null, min: number, max: number): boolean {
  return (
    value !== null && (!Number.isInteger(value) || value < min || value > max)
  );
}

function pairProblem(v: Record<FieldKey, number | null>): string | null {
  if ((v.max_step === null) !== (v.step_window_minutes === null)) {
    return "Set the largest step and its time window together, or leave both blank.";
  }
  if ((v.spike_window === null) !== (v.spike_sigma === null)) {
    return "Set the spike window and its deviation together, or leave both blank.";
  }
  return null;
}

function problemWith(v: Record<FieldKey, number | null>): string | null {
  for (const key of ["range_min", "range_max", "max_step"] as const) {
    const value = v[key];
    if (value !== null && Math.abs(value) > BOUNDS.value) {
      return "A value is outside the allowed size.";
    }
  }
  if (
    v.range_min !== null &&
    v.range_max !== null &&
    v.range_min > v.range_max
  ) {
    return "The lowest value must not be above the highest.";
  }
  const paired = pairProblem(v);
  if (paired) return paired;
  if (v.max_step !== null && v.max_step <= 0) {
    return "The largest step must be above zero.";
  }
  if (badInt(v.step_window_minutes, 1, BOUNDS.maxWindowMinutes)) {
    return `The step window is a whole number of minutes, 1 to ${BOUNDS.maxWindowMinutes}.`;
  }
  if (badInt(v.stuck_count, 2, BOUNDS.maxStuckCount)) {
    return `Equal values in a row is a whole number, 2 to ${BOUNDS.maxStuckCount}.`;
  }
  if (badInt(v.spike_window, 3, BOUNDS.maxSpikeWindow)) {
    return `The spike window is a whole number of values, 3 to ${BOUNDS.maxSpikeWindow}.`;
  }
  if (
    v.spike_sigma !== null &&
    (v.spike_sigma <= 0 || v.spike_sigma > BOUNDS.maxSigma)
  ) {
    return `The spike deviation is above 0 and at most ${BOUNDS.maxSigma}.`;
  }
  return null;
}
