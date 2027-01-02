"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { createContext, Fragment, useState, useTransition } from "react";

export const HandoverReadFailed = createContext(false);

/** A failed organisation lookup leaves the scope unknown until the next read. */
export function HandoverOrganisation({
  children,
  organisationId,
}: {
  children: ReactNode;
  organisationId?: string | null;
}) {
  const [lastOrganisation, setLastOrganisation] = useState(organisationId);
  if (organisationId !== undefined && organisationId !== lastOrganisation) {
    setLastOrganisation(organisationId);
  }
  const scope =
    organisationId === undefined ? lastOrganisation : organisationId;
  return <Fragment key={scope}>{children}</Fragment>;
}

/** Keep the same forms mounted during a failed read, with writes disabled. */
export function ReadHandoverRecords({
  children,
  retryable,
}: {
  children: ReactNode;
  retryable: boolean;
}) {
  const [lastRead, setLastRead] = useState(children);
  if (!retryable && lastRead !== children) setLastRead(children);
  const records = retryable ? lastRead : children;
  if (!records) return null;
  return (
    <HandoverReadFailed.Provider value={retryable}>
      <fieldset className="min-w-0 space-y-6" disabled={retryable}>
        {retryable ? (
          <p className="text-muted-foreground text-sm">
            Showing handovers from when this page was last read. Saving is
            available once the handovers can be read again.
          </p>
        ) : null}
        {records}
      </fieldset>
    </HandoverReadFailed.Provider>
  );
}

export function ReadHandoversAgain() {
  const router = useRouter();
  const [reading, start] = useTransition();
  return (
    <Button
      className="min-h-11"
      disabled={reading}
      onClick={() => start(() => router.refresh())}
      type="button"
      variant="outline"
    >
      {reading ? "Reading handovers…" : "Read handovers again"}
    </Button>
  );
}
