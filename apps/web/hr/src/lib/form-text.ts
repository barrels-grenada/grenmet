/** One text field of a form, trimmed; empty when it is not there. */
export function formText(data: FormData, key: string): string {
  const raw = data.get(key);
  return typeof raw === "string" ? raw.trim() : "";
}
