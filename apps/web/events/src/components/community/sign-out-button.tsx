"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { reportError } from "@/lib/report-error";

const FAILED =
  "You may still be signed in. Check your connection and try again.";
const OTHER_PERSON =
  "Nobody was signed out: another account is signed in here now. Reload the page to see whose.";

/** `account`: whose page this is, so that an old page signs out nobody else. */
export function SignOutButton({ account }: Readonly<{ account?: string }>) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function signOut() {
    let check: string | undefined;
    setPending(true);
    setProblem(null);
    try {
      const body = new FormData();
      if (account) body.set("account", account);
      const response = await fetch("/auth/logout", { body, method: "POST" });
      if (response.status === 409) {
        setProblem(OTHER_PERSON);
        setPending(false);
        return;
      }
      if (!response.ok) {
        throw new Error(`Sign-out answered ${response.status}`);
      }
      ({ check } = (await response.json()) as { check?: string });
    } catch (error) {
      reportError(error, "events-sign-out");
      setProblem(FAILED);
      setPending(false);
      return;
    }
    // Events had no sign-in left to end: auth's page says whether Barrels has one.
    if (check) {
      window.location.assign(check);
      return;
    }
    router.replace("/");
    router.refresh();
  }

  return (
    <div>
      <Button
        disabled={pending}
        onClick={signOut}
        type="button"
        variant="ghost"
      >
        Sign out
      </Button>
      {problem ? (
        <p className="text-caption text-destructive" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
