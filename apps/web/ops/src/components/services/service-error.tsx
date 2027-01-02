"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { captureException } from "@sentry/nextjs";
import { useEffect } from "react";

/** The `error.tsx` of each service. It renders inside the layout, so the menu stays. */
export function ServiceError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    captureException(error, { tags: { digest: error.digest } });
  }, [error]);

  return (
    <div className="mx-auto max-w-xl space-y-3 p-6" role="alert">
      <h1 className="text-2xl font-semibold">This page could not be loaded</h1>
      <p className="text-muted-foreground">
        A service it depends on may be unavailable for a moment. Try again, or
        use the menu to go on elsewhere.
      </p>
      {error.digest ? (
        <p className="text-muted-foreground font-mono text-sm">
          Reference: {error.digest}
        </p>
      ) : null}
      <Button className="min-h-12" onClick={() => retry()} type="button">
        Try again
      </Button>
    </div>
  );
}
