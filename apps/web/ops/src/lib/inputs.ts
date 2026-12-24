import {
  incidentCheckUpdateSchema,
  incidentNoteCreateSchema,
  incidentReopenSchema,
  incidentTimelineCreateSchema,
} from "@barrelsgd/api-client";
import { z } from "zod";
import { observedField, occurredField } from "@/lib/occurred";
import { STALE_FORM } from "@/lib/once";
import { wantsJson } from "@/lib/request-guards";

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value ? value : undefined));

/** What the two forms post. Limits mirror `OpsLogEntryCreate` and `IncidentCreate`. */
export const entryFormSchema = z.object({
  text: z.string().trim().min(1, "Write what happened").max(5000),
  location: optional(200),
  category_id: optional(100),
  logId: optional(100),
  occurred_at: occurredField,
});

export const incidentFormSchema = z.object({
  title: z.string().trim().min(1, "Give the incident a title").max(200),
  summary: optional(10_000),
  location: optional(200),
  category_id: optional(100),
  occurred_at: occurredField,
  airport: z
    .union([
      z.literal(""),
      z.string().regex(/^[A-Z]{4}$/u, "Choose an airport"),
    ])
    .optional()
    .transform((v) => v || undefined),
  exercise: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v === true || v === "true" || v === "on"),
});

// Browsers post textarea line breaks as CRLF. Count them as one, as in the field.
const incidentText = z
  .string()
  .transform((v) => v.replace(/\r\n?/gu, "\n").trim());
const formBoolean = z
  .union([z.boolean(), z.enum(["true", "false", "on"])])
  .transform((v) => v === true || v === "true" || v === "on");

export const actionFormSchema = z.object({
  text: incidentText.pipe(incidentTimelineCreateSchema.shape.text),
});

const station = z.string().regex(/^[A-Z]{4}$/u, "Choose an airport.");

/** Look the report up, or keep the one typed with the time it was observed. */
export const weatherFormSchema = z.discriminatedUnion("how", [
  z.object({ how: z.literal("find"), station }),
  z.object({
    how: z.literal("type"),
    observed_at: observedField,
    report: incidentText.pipe(
      z.string().min(1, "Type the weather report.").max(1000)
    ),
    station,
  }),
]);
export type WeatherForm = z.output<typeof weatherFormSchema>;

export const checkFormSchema = z.object({
  check_id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/u),
  done: formBoolean.pipe(incidentCheckUpdateSchema.shape.done),
});

export const noteFormSchema = z.object({
  text: incidentText.pipe(incidentNoteCreateSchema.shape.text),
  private: formBoolean.optional().pipe(incidentNoteCreateSchema.shape.private),
});

export const reopenFormSchema = z.object({
  reason: incidentText.pipe(incidentReopenSchema.shape.reason),
});

/** The comment form on an ops log entry. Limit mirrors `OpsLogCommentCreate`. */
export const commentFormSchema = z.object({
  text: z.string().trim().min(1, "Write the update").max(5000),
});

/** A `datetime-local` value read as Grenada time (UTC-4, no daylight saving). */
const localTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u, "Give the date and time")
  .transform((value) => `${value}:00-04:00`)
  .refine((value) => Number.isFinite(Date.parse(value)), "Not a real date");

const MAX_SHIFT_MS = 31 * 24 * 60 * 60 * 1000;

/** The hand-over form. Limits mirror `OpsLogHandoverCreate` and its period rules. */
export const handoverFormSchema = z
  .object({
    from: localTime,
    to: localTime,
    // A form posts a line break as two characters; the API counts one.
    note: z
      .string()
      .transform((v) => v.replace(/\r\n?/gu, "\n").trim())
      .pipe(z.string().max(2000, "Keep the note to 2000 characters"))
      .optional()
      .transform((v) => (v ? v : undefined)),
  })
  .refine((v) => Date.parse(v.to) > Date.parse(v.from), {
    message: "The shift must end after it starts",
  })
  .refine((v) => Date.parse(v.to) - Date.parse(v.from) <= MAX_SHIFT_MS, {
    message: "A handover covers at most 31 days",
  });

/** Mark as an open item ("open") or close it ("close"). */
export const followUpFormSchema = z.object({
  change: z.enum(["open", "close"]),
  /** The entry's `updated_at` as it was shown, sent back unchanged. */
  version: z.string(STALE_FORM).min(1, STALE_FORM).max(40),
});

/** Acknowledging sends nothing but the confirmation. */
export const acknowledgeFormSchema = z.object({});

/** Largest body a write route reads. The biggest valid form is about 50 KB of text. */
export const MAX_BODY_BYTES = 64 * 1024;

export class BodyTooLargeError extends Error {
  constructor() {
    super("Request body too large");
    this.name = "BodyTooLargeError";
  }
}

/** The body as text, stopping at the cap so the cap bounds what the handler reads. */
async function readCapped(request: Request): Promise<string> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new BodyTooLargeError();
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new BodyTooLargeError();
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * A JSON body, or a plain HTML form post (scripts off), as a flat object.
 * Throws `BodyTooLargeError` past `MAX_BODY_BYTES`; any other unreadable body is null.
 */
export async function readBody(request: Request): Promise<unknown> {
  const type = request.headers.get("content-type") ?? "";
  const text = await readCapped(request);
  try {
    if (wantsJson(request)) return JSON.parse(text);
    const form = await new Response(text, {
      headers: { "content-type": type },
    }).formData();
    return Object.fromEntries(
      [...form.entries()].filter(([, v]) => typeof v === "string")
    );
  } catch {
    return null;
  }
}
