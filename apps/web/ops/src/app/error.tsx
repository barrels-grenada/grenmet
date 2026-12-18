"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";

// Renders inside the root layout.
export default function RouteError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <div className="mx-auto max-w-xl space-y-3 p-6" role="alert">
      <h1 className="text-2xl font-semibold">This page could not be loaded</h1>
      <p className="text-muted-foreground">
        Something went wrong. Try again in a moment.
      </p>
      {error.digest ? (
        <p className="text-muted-foreground font-mono text-sm">
          Reference: {error.digest}
        </p>
      ) : null}
      <Button onClick={() => retry()} type="button">
        Try again
      </Button>
    </div>
  );
}
