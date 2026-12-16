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

/** A JSON body, or a plain HTML form post (scripts off), as a flat object. */
export async function readBody(request: Request): Promise<unknown> {
  const type = request.headers.get("content-type") ?? "";
  try {
    if (type.includes("application/json")) return await request.json();
    const form = await request.formData();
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
