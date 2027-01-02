"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import { captureException } from "@sentry/nextjs";
import { useEffect } from "react";

// Renders inside the root layout.
export default function RouteError({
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
    <>
      <SkipLink />
      <main
        className="mx-auto max-w-xl space-y-3 p-6 outline-none"
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
      >
        <div className="space-y-3" role="alert">
          <h1 className="text-2xl font-semibold">
            This page could not be loaded
          </h1>
          <p className="text-muted-foreground">
            Something went wrong. Try again in a moment.
          </p>
          {error.digest ? (
            <p className="text-muted-foreground font-mono text-sm">
              Reference: {error.digest}
            </p>
          ) : null}
          <Button className="min-h-11" onClick={() => retry()} type="button">
            Try again
          </Button>
        </div>
      </main>
    </>
  );
}
