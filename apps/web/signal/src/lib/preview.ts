import generated from "@/generated/cms.json";

/** The stories are dated previews no person has reviewed, until the CMS is the source. */
export const IS_PREVIEW = generated.source !== "cms";

/** Shown on every page while they are. */
export const PREVIEW_NOTICE =
  "This is a preview from October 2026, not current news.";

/** A collection's words, without the preview's once the CMS is the source. */
export const collectionText = <T extends { published: object }>(
  collection: T
): T => (IS_PREVIEW ? collection : { ...collection, ...collection.published });
