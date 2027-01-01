"use client";

import { useEffect } from "react";
import { captureClientException } from "@/lib/client-error-monitor";

// Last-resort boundary: replaces the root layout, so it renders its own
// document and cannot rely on app styles.
export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    captureClientException(error, { tags: { digest: error.digest } });
  }, [error]);

  return (
    <html className="barrels-theme" lang="en">
      <body>
        <h2>Something went wrong</h2>
        <button onClick={() => retry()} type="button">
          Try again
        </button>
      </body>
    </html>
  );
}
