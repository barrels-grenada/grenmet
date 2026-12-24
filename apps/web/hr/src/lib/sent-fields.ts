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
