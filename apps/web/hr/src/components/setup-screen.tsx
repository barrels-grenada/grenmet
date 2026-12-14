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
      className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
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
}: {
  noun: string;
  reason: "not-admin" | "not-found" | "unavailable";
}) {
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
