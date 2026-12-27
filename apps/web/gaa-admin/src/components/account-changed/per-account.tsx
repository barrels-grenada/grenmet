"use client";

import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";

/** The account that opened this tab; a reload starts again. */
let openedFor: string | null = null;

/** Whether a refresh brought another person's page into this tab. */
function useChangedHands(): boolean {
  const { id } = useSessionUser();
  const [first] = useState(() => {
    // The server renders for everybody.
    if (typeof window === "undefined") return id;
    openedFor ??= id;
    return openedFor;
  });
  return first !== id;
}

/**
 * Shows the pages of the person who opened the tab. When the layout is read again for
 * another person, a notice takes the place of it all until that person goes on: what
 * was read before is still in memory.
 */
export function PerAccount({ children }: { children: ReactNode }) {
  return useChangedHands() ? <AskWho /> : children;
}

/** Takes the page's place, so it reads the account again itself when looked at. */
function AskWho() {
  const { email, full_name } = useSessionUser();
  const { refresh } = useRouter();
  const name = full_name || email;
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  return (
    <div
      className="m-4 max-w-xl space-y-3 rounded-md border p-4 text-sm"
      role="alert"
    >
      <p className="font-medium">{name} is signed in now</p>
      <p>
        Somebody else opened this tab. What was typed here before and not saved
        is no longer on this page.
      </p>
      <p>
        Not {name}? Ask {name} first. Then press the button, choose Log out of
        all apps in the account menu of the portal and sign in as yourself. That
        signs {name} out everywhere, also on other computers and phones.
      </p>
      <Button
        className="min-h-11"
        onClick={() => window.location.reload()}
        type="button"
      >
        Go on as {name}
      </Button>
    </div>
  );
}
