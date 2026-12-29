"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  BARRELS_SUPPORT_EMAIL,
  BARRELS_SUPPORT_HREF,
} from "@barrelsgd/ui/lib/support";
import { captureException } from "@sentry/nextjs";
import { useEffect } from "react";

// Renders inside the root layout, so site navigation stays usable.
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
    <div className="mx-auto max-w-xl space-y-3 p-6" role="alert">
      <h1 className="text-2xl font-semibold">This page could not be loaded</h1>
      <p className="text-muted-foreground text-base leading-relaxed">
        Something went wrong on our side. Try again in a moment.
      </p>
      {error.digest ? (
        <p className="text-muted-foreground font-mono text-base leading-relaxed">
          Reference: {error.digest}
        </p>
      ) : null}
      <p className="text-muted-foreground text-base leading-relaxed">
        If it keeps happening, email{" "}
        <a className="underline" href={BARRELS_SUPPORT_HREF}>
          {BARRELS_SUPPORT_EMAIL}
        </a>
        .
      </p>
      <Button onClick={() => retry()} type="button">
        Try again
      </Button>
    </div>
  );
}
