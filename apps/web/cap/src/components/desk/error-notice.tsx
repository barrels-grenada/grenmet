"use client";

import { checkSignIn } from "@barrelsgd/admin-kit/lib/session-lock";
import type { ReactNode } from "react";
import { useEffect } from "react";
import type { DeskError } from "@/lib/desk/errors";

/** Has the page's own watch look first: a locked page is unlocked where it is. */
function SignInLink() {
  useEffect(() => {
    checkSignIn();
  }, []);
  return (
    <a
      className="text-info font-medium underline"
      href="/desk/signin"
      rel="noopener"
      target="_blank"
    >
      Sign in again (opens a new tab)
    </a>
  );
}

/** A refused or failed desk action, with every problem listed on its own line. */
export function DeskErrorNotice({
  action,
  children,
  error,
}: {
  /** Shown last: what to do now. */
  action?: ReactNode;
  /** Shown first: where a run of several steps stopped. */
  children?: ReactNode;
  error: DeskError | null;
}) {
  if (!error) return null;
  return (
    <div
      className="border-destructive bg-destructive/10 text-body-sm space-y-2 rounded-lg border p-4"
      role="alert"
    >
      {children}
      <p className="text-destructive font-semibold">{error.title}</p>
      {error.items.length > 0 ? (
        <ul className="text-foreground list-disc space-y-1 pl-5">
          {[...new Set(error.items)].map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : null}
      {error.kind === "session" ? <SignInLink /> : null}
      {error.kind === "two-step" ? (
        <a
          className="text-info block w-fit font-medium underline"
          href="/desk/signin"
          rel="noopener"
          target="_blank"
        >
          Sign in (opens a new tab)
        </a>
      ) : null}
      {action}
    </div>
  );
}
