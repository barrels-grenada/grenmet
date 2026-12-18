import { z } from "zod";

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
  logId: optional(100),
});

export const incidentFormSchema = z.object({
  title: z.string().trim().min(1, "Give the incident a title").max(200),
  summary: optional(10_000),
  location: optional(200),
  category_id: optional(100),
  exercise: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v === true || v === "true" || v === "on"),
});

/** The response-action form on an incident page. Limit mirrors `IncidentTimelineCreate`. */
export const actionFormSchema = z.object({
  text: z.string().trim().min(1, "Write the action taken").max(5000),
});

/** The comment form on an ops log entry. Limit mirrors `OpsLogCommentCreate`. */
export const commentFormSchema = z.object({
  text: z.string().trim().min(1, "Write the update").max(5000),
});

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
    if (type.includes("application/json")) return JSON.parse(text);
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

export function wantsJson(request: Request): boolean {
  return (request.headers.get("content-type") ?? "").includes(
    "application/json"
  );
}
