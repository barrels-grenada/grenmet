/** Controls a thumb can hit, the same on every page with forms. */
export const LINK =
  "hover:bg-muted inline-flex min-h-12 items-center gap-2 rounded-md border px-4";
export const BUTTON =
  "bg-primary text-primary-foreground inline-flex min-h-12 items-center justify-center gap-2 rounded-md px-5 font-medium";
export const FIELD =
  "bg-background mt-1 block min-h-12 w-full rounded-md border px-3 py-2 text-base";

/** The older desk controls keep their compact size from lg up. */
export const COMPACT_LINK =
  "inline-flex items-center rounded-md border px-3 py-1.5 text-sm max-lg:min-h-11";
export const COMPACT_FIELD =
  "bg-background rounded-md border px-2 py-1.5 text-base max-lg:min-h-11 lg:text-sm";

/**
 * Short fields side by side where there is room, such as on a tablet. It follows
 * the room and not the screen (the menu takes some), so a form around it needs
 * `@container`.
 */
export const FIELDS = "grid items-start gap-4 @md:grid-cols-2";
/** A point beside what is said about it; the same rule for the item around it. */
export const BESIDE =
  "grid gap-x-8 gap-y-3 @2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]";
