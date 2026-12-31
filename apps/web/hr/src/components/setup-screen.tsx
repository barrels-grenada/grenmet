import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

/** Link back to one level up in setup. */
export function BackLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <Link
      className="inline-flex min-h-11 min-w-11 items-center text-sm underline underline-offset-4"
      href={href as Route}
    >
      {children}
    </Link>
  );
}

/** The two non-data states of a setup list: refused, or failed (never an empty list). */
export function SetupLoadProblem({
  noun,
  reason,
  shared = false,
}: {
  noun: string;
  reason: "not-admin" | "not-found" | "unavailable";
  /** The list is shared by every organisation, so access is not per organisation. */
  shared?: boolean;
}) {
  if (shared && (reason === "not-admin" || reason === "not-found")) {
    return (
      <p className="text-muted-foreground">
        {noun} are shared by every organisation. This account may not see them
        here, and changing them needs a permission held across all
        organisations.
      </p>
    );
  }
  if (reason === "not-admin" || reason === "not-found") {
    return (
      <p className="text-muted-foreground">
        {noun} are set up by HR administrators of this organisation.
      </p>
    );
  }
  return (
    <p className="text-muted-foreground" role="alert">
      We could not load the {noun.toLowerCase()} just now. Refresh the page to
      try again.
    </p>
  );
}

/** Said on screens whose data belongs to the country or every organisation, not this one. */
export function SharedCatalogueNote({
  noun,
  permission,
}: {
  noun: string;
  /** The key the API asks for when they are changed. */
  permission: "roster.holidays.manage" | "roster.shift_types.manage";
}) {
  return (
    <p className="text-muted-foreground text-sm">
      {noun} are shared by every organisation, not just this one. Changing them
      needs a permission of its own (<code>{permission}</code>) held across all
      organisations; if you only manage this organisation, a save is refused.
    </p>
  );
}
