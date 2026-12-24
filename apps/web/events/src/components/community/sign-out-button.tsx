"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { reportError } from "@/lib/report-error";

export function SignOutButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    setPending(true);
    setFailed(false);
    try {
      const response = await fetch("/auth/logout", { method: "POST" });
      if (!response.ok) {
        throw new Error(`Sign-out answered ${response.status}`);
      }
    } catch (error) {
      reportError(error, "events-sign-out");
      setFailed(true);
      setPending(false);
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
      {failed ? (
        <p className="text-caption text-destructive" role="alert">
          You may still be signed in. Check your connection and try again.
        </p>
      ) : null}
    </div>
  );
}
