/**
 * What this page holds that is not saved yet: a form with new text, or a photo
 * that did not go out. A form that went in reads the page again only when this
 * is empty.
 */
export const unsaved = new Set<object>();

/** The photos among them: a form that ends the record waits for these. */
export const unsentPhotos = new Set<object>();

/**
 * The forms that wait for an answer, and whether each ends the record. That one
 * and the others of the page wait for each other.
 */
export const underWay = new Map<object, boolean>();
