import type { SenderRequestCreate } from "@barrelsgd/api-client";
import {
  assistanceDetailsSchema,
  coldStorageDetailsSchema,
  feedbackDetailsSchema,
  filmingDetailsSchema,
  footageDetailsSchema,
  lateOpeningDetailsSchema,
  lostPropertyDetailsSchema,
  noiseDetailsSchema,
  senderRequestCreateSchema,
} from "@barrelsgd/api-client";
import type { RequestField, RequestForm } from "@/lib/request-kinds";

/** Field name to the sentence shown under it. */
export type Problems = Record<string, string>;

const TIME_ZONE = "America/Grenada";
/** How far a date may be from today, either way: MAX_DAYS in the API. */
const MAX_DAYS = 365;
const DAY_MS = 86_400_000;

// Lengths and allowed values come from the generated API schemas, so they cannot
// drift from the API. The API checks every rule again.
const DETAILS_SCHEMAS = {
  lost_property: lostPropertyDetailsSchema,
  assistance: assistanceDetailsSchema,
  feedback: feedbackDetailsSchema,
  filming: filmingDetailsSchema,
  footage: footageDetailsSchema,
  noise: noiseDetailsSchema,
  late_opening: lateOpeningDetailsSchema,
  cold_storage: coldStorageDetailsSchema,
};

export const SENDER_FIELDS: readonly RequestField[] = [
  {
    name: "name",
    label: "Your name",
    type: "text",
    required: true,
    problem: "Enter your name in 2 to 120 characters.",
  },
  {
    name: "email",
    label: "Email",
    type: "email",
    required: true,
    hint: "We send our answer here.",
    problem: "Enter an email address, for example name@example.com.",
  },
  {
    name: "phone",
    label: "Phone",
    type: "tel",
    problem: "Enter 5 to 40 digits. Spaces and + - ( ) are fine.",
  },
];

export function airportField(airports: readonly string[]): RequestField[] {
  if (airports.length === 0) {
    return [];
  }
  return [
    {
      name: "airport",
      label: "Airport",
      type: "select",
      required: true,
      problem: "Choose the airport.",
      options: airports.map((name) => ({ value: name, label: name })),
    },
  ];
}

/** A day in Grenada as YYYY-MM-DD, `offset` days from `now`. */
export function grenadaDay(now: Date, offset = 0): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(
    new Date(now.getTime() + offset * DAY_MS)
  );
}

export function dayLimits(
  field: RequestField,
  now: Date
): { max?: string; min?: string } {
  if (field.type === "past-date") {
    return { min: grenadaDay(now, -MAX_DAYS), max: grenadaDay(now) };
  }
  if (field.type === "coming-date") {
    return { min: grenadaDay(now), max: grenadaDay(now, MAX_DAYS) };
  }
  return {};
}

function readField(field: RequestField, data: FormData): unknown {
  if (field.type === "checks") {
    return data.getAll(field.name);
  }
  const text = String(data.get(field.name) ?? "").trim();
  if (text === "") {
    return;
  }
  return field.type === "number" ? Number(text) : text;
}

function readFields(
  fields: readonly RequestField[],
  data: FormData
): Record<string, unknown> {
  return Object.fromEntries(
    fields
      .map((field) => [field.name, readField(field, data)] as const)
      .filter(([, value]) => value !== undefined)
  );
}

function outsideLimits(
  field: RequestField,
  values: Record<string, unknown>,
  now: Date
): boolean {
  const value = values[field.name];
  const { min, max } = dayLimits(field, now);
  return (
    typeof value === "string" &&
    ((min !== undefined && value < min) || (max !== undefined && value > max))
  );
}

/** Pairs where the second answer must not be below the first. */
const ORDERED = [
  ["start_date", "end_date"],
  ["min_temperature_c", "max_temperature_c"],
] as const;

function outOfOrder(values: Record<string, unknown>): string[] {
  return ORDERED.filter(([low, high]) => {
    const [first, second] = [values[low], values[high]];
    return (
      (typeof first === "string" &&
        typeof second === "string" &&
        second < first) ||
      (typeof first === "number" &&
        typeof second === "number" &&
        second < first)
    );
  }).map(([, high]) => high);
}

function minutes(time: string) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

function timeProblems(values: Record<string, unknown>, now: Date | null) {
  const wrong: string[] = [];
  const { from_time, to_time } = values;
  if (typeof from_time === "string" && typeof to_time === "string") {
    const duration = minutes(to_time) - minutes(from_time);
    if (duration <= 0 || duration > 60) wrong.push("to_time");
  }
  if (now && values.occurred_on === grenadaDay(now)) {
    const clock = new Intl.DateTimeFormat("en-GB", {
      timeZone: TIME_ZONE,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(now);
    for (const field of ["heard_at", "from_time", "to_time"]) {
      const value = values[field];
      if (typeof value === "string" && value > clock) wrong.push(field);
    }
  }
  return wrong;
}

const senderSchema = senderRequestCreateSchema.omit({
  details: true,
  request_key: true,
  retention_days: true,
  turnstile_token: true,
});

export type ParsedRequest =
  | {
      body: Omit<
        SenderRequestCreate,
        "request_key" | "retention_days" | "turnstile_token"
      >;
      ok: true;
    }
  | { ok: false; problems: Problems };

/**
 * Reads the form and checks it; every wrong field gets its own sentence. Without
 * `now` the dates are not held against today.
 */
export function parseRequest(
  form: RequestForm,
  airports: readonly string[],
  data: FormData,
  now: Date | null
): ParsedRequest {
  const senderFields = [...SENDER_FIELDS, ...airportField(airports)];
  const senderAnswers = readFields(senderFields, data);
  const sender = senderSchema.safeParse(senderAnswers);
  const answers = readFields(form.fields, data);
  const details = DETAILS_SCHEMAS[form.kind].safeParse({
    ...answers,
    kind: form.kind,
  });
  const wrong = new Set<string>([
    ...(sender.error?.issues ?? []).map((issue) => String(issue.path[0])),
    ...(details.error?.issues ?? []).map((issue) => String(issue.path[0])),
    ...form.fields
      .filter((field) => now && outsideLimits(field, answers, now))
      .map((field) => field.name),
    ...outOfOrder(answers),
    ...timeProblems(answers, now),
  ]);
  if (airports.length > 0 && !senderAnswers.airport) {
    wrong.add("airport");
  }
  if (wrong.size === 0 && sender.success && details.success) {
    return { ok: true, body: { ...sender.data, details: details.data } };
  }
  const problems: Problems = {};
  // In the order on the page, so the first one is where the visitor goes back to.
  for (const field of [
    ...airportField(airports),
    ...form.fields,
    ...SENDER_FIELDS,
  ]) {
    if (wrong.has(field.name)) {
      problems[field.name] = field.problem;
    }
  }
  return { ok: false, problems };
}

export function formatDay(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "long",
    timeZone: TIME_ZONE,
  }).format(new Date(iso));
}
