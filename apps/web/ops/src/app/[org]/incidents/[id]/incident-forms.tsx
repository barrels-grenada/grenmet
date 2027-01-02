"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import type { ReactNode } from "react";
import { createContext, useContext, useEffect, useState } from "react";

import { KeptFormBusy } from "@/components/kept-form";
import { underWay } from "@/lib/unsaved";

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
          if (!event.defaultPrevented) setPending(true);
        }}
        onSubmitCapture={(event) => {
          const { currentTarget } = event;
          const sending = [...underWay.keys()].some(
            (form) => form instanceof Node && currentTarget.contains(form)
          );
          if (pending || sending) {
            event.preventDefault();
            event.stopPropagation();
          }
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
  const saving = useContext(KeptFormBusy);
  return (
    <Button
      className="min-h-11"
      disabled={pending || saving}
      type="submit"
      variant={outline ? "outline" : "default"}
    >
      {children}
    </Button>
  );
}
