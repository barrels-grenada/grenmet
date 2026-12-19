import type { ProductKind } from "@barrelsgd/gms/products";
import { isBulletin } from "@barrelsgd/gms/products";

/** Bulletin purposes that name a raised notice; the API refuses them too. */
const RAISED_NOTICES = new Set(["Watch", "Warning"]);

/**
 * GMS alerts are green only (ADR-0051). A draft saved earlier at yellow or
 * above, or with a Watch or Warning bulletin purpose, must be lowered to green
 * (and to Information, Advisory or All clear) or raised to a CAP warning
 * before it can be saved again; older saved revisions are never rewritten.
 */
export function isAboveGreen(
  kind: ProductKind,
  level: string | undefined,
  notice?: string
) {
  if (!isBulletin(kind)) {
    return false;
  }
  return (!!level && level !== "Green") || RAISED_NOTICES.has(notice ?? "");
}

export const ABOVE_GREEN_MESSAGE =
  "This alert is at a level above green or is a Watch or Warning notice. GMS alerts are green only now: raise it to a warning (a CAP alert) or change the level to green and the bulletin purpose to Information, Advisory or All clear before saving.";
