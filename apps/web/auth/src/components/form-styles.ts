// Shared by every auth form so fields, labels and buttons read as one system.
// Barrels "Plain" look: blue `primary` for the one main action, `ring` for focus.

// 16px on phones: iOS Safari zooms the page on focus for smaller text.
export const inputClass =
  "min-h-13 w-full rounded-xl border border-input bg-background px-4 py-3 text-body-base text-foreground outline-none transition placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring";

export const labelClass = "block font-bold text-body text-foreground";

export const primaryButtonClass =
  "flex min-h-13 w-full items-center justify-center rounded-xl bg-primary px-5 py-3 text-center font-bold text-body-base text-primary-foreground transition hover:bg-primary/90 disabled:opacity-60";

export const secondaryButtonClass =
  "flex min-h-13 w-full items-center justify-center gap-2.5 rounded-xl border border-input px-5 py-3 text-center font-bold text-body-base text-foreground transition hover:bg-muted disabled:opacity-60";

// Deliberately no colour class: text links keep the surrounding text colour, as
// they always have. A colour class here would now apply and recolour them.
// The min height keeps the tap target at 44px on touch screens; a mouse keeps the line.
export const textLinkClass =
  "inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline pointer-fine:min-h-0";

// A link inside a sentence. The padding widens the tap target and, on an inline
// link, leaves the lines of the sentence where they are.
export const inlineLinkClass = "py-3 font-medium underline underline-offset-4";

// A second choice beside the one main button: a blue link with a full tap target.
export const quietActionClass =
  "inline-flex min-h-11 items-center justify-center px-2 text-center font-bold text-body text-info underline-offset-4 hover:underline disabled:text-muted-foreground disabled:no-underline";

export const errorBoxClass =
  "rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-destructive text-sm";

export const noticeBoxClass =
  "rounded-lg border border-border bg-muted px-4 py-3 text-foreground text-sm";
