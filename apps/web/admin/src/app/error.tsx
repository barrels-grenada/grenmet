"use client";

import { PlainPage } from "@/components/plain-page";
import { RouteErrorContent } from "@/components/route-error-content";

// Renders inside the root layout, outside the admin shell.
export default function RouteError(
  props: Readonly<{ error: Error & { digest?: string }; retry: () => void }>
) {
  return (
    <PlainPage>
      <RouteErrorContent {...props} />
    </PlainPage>
  );
}
