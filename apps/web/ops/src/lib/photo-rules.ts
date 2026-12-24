/** What a photo may be; `storage/uploads.py` has the same limits and the last word. */
export const PHOTO_TYPES: readonly string[] = [
  "image/jpeg",
  "image/png",
  "image/webp",
];
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
/** The most photos one answer takes. */
export const PHOTOS_MOST = 10;

export const PHOTO_TOO_LARGE =
  "This photo is larger than 10 MB. Take a smaller one.";
export const PHOTO_WRONG_TYPE = "Choose a photo in JPEG, PNG or WebP.";
export const PHOTO_FAILED =
  "The photo could not be saved. Check your connection and try again.";
