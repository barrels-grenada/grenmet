import type {
  CapEventIconItem,
  CapEventIconsPublic,
} from "@barrelsgd/api-client";

/**
 * The OASIS event term a warning event is published with (#1308): the catalogue
 * entry for the event, else the "other event" fallback, so every named event
 * carries a term. Null while the flag is off (no catalogue) or with no event typed.
 */
export function eventTermFor(
  catalogue: CapEventIconsPublic | null | undefined,
  event: string
): CapEventIconItem | null {
  const wanted = event.trim().toLowerCase();
  if (!(catalogue?.enabled && wanted)) {
    return null;
  }
  return (
    catalogue.items.find((item) => item.event === wanted) ??
    catalogue.fallback ??
    null
  );
}
