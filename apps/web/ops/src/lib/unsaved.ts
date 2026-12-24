/**
 * What this page holds that is not saved yet: a form with new text, or a photo
 * that did not go out. A form that went in reads the page again only when this
 * is empty.
 */
export const unsaved = new Set<object>();

/** The photos among them: a form that ends the record waits for these. */
export const unsentPhotos = new Set<object>();

/** The forms that wait for an answer: one that ends the record waits for them. */
export const underWay = new Set<object>();
