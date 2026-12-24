import { isUuid } from "@/lib/leave-request-state";

/** What a refused form sent, by field name, so the page can show it again. */
export type SentFields = Partial<Record<string, string>>;

/**
 * React empties a form after its action, also after a refusal, and with scripts
 * off the page is drawn anew. The signature is never among the names: a person
 * agrees to sign each time.
 */
export function sentFields(
  data: FormData,
  names: readonly string[]
): SentFields {
  const sent: SentFields = {};
  for (const name of names) {
    const value = data.get(name);
    if (typeof value === "string" && value) {
      sent[name] = value;
    }
  }
  return sent;
}

/** The id of the opened form, or nothing when it is not one of ours. */
export function requestId(data: FormData): string | undefined {
  const value = data.get("request_id");
  return typeof value === "string" && isUuid(value) ? value : undefined;
}
