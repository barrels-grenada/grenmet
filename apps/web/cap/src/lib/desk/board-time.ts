const GRENADA = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Grenada",
});

/** A UTC instant in Grenada time, or a plain "Not set". */
export function grenadaTime(iso: string | null | undefined): string {
  if (!iso) return "Not set";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : `${GRENADA.format(date)} AST`;
}
