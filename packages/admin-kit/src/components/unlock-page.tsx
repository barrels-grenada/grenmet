"use client";

import { useState } from "react";
import { signOutOf } from "../lib/sign-out";
import type { UnlockFormProps } from "./unlock-form";
import { UnlockForm } from "./unlock-form";

/** The locked screen for a page that is opened anew: unlock, then go on to it. */
export function UnlockPage({
  returnTo,
  ...form
}: Omit<UnlockFormProps, "onAnswer"> & {
  /** A local path, checked by the page (`getSafeLocalReturnTo`). */
  readonly returnTo: string;
}) {
  const [leaving, setLeaving] = useState(false);
  return (
    <section
      aria-busy={leaving}
      className="mx-auto w-full max-w-sm space-y-4 px-4 py-12"
    >
      <h1 className="text-2xl font-semibold">Welcome back</h1>
      <p className="text-muted-foreground wrap-anywhere">
        You are still signed in as {form.name}. It is locked because nothing was
        done for a while.
      </p>
      <UnlockForm
        {...form}
        onAnswer={() => {
          // Open, or over: the page itself shows the one and asks to sign in for the other.
          setLeaving(true);
          window.location.assign(returnTo);
        }}
        signOut={signOutOf(form.account, form.signOut)}
      />
    </section>
  );
}
