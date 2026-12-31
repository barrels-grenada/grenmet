"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import type { ReactNode } from "react";
import { createContext, useContext, useEffect, useState } from "react";

const Pending = createContext(false);
/** A stopped post raises no event, so the lock cannot last for ever. */
const RELEASE_AFTER = 30_000;

/** All forms navigate the same page. Let the first native post finish. */
export function IncidentForms({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!pending) return;
    const release = setTimeout(() => setPending(false), RELEASE_AFTER);
    return () => clearTimeout(release);
  }, [pending]);

  useEffect(() => {
    function restored(event: PageTransitionEvent) {
      if (event.persisted) setPending(false);
    }
    window.addEventListener("pageshow", restored);
    return () => window.removeEventListener("pageshow", restored);
  }, []);

  return (
    <Pending value={pending}>
      <div
        className="space-y-6"
        onSubmit={(event) => {
          if (pending) event.preventDefault();
          else setPending(true);
        }}
      >
        {children}
      </div>
    </Pending>
  );
}

export function IncidentSubmit({
  children,
  outline,
}: {
  children: ReactNode;
  outline?: boolean;
}) {
  const pending = useContext(Pending);
  return (
    <Button
      className="min-h-11"
      disabled={pending}
      type="submit"
      variant={outline ? "outline" : "default"}
    >
      {children}
    </Button>
  );
}
