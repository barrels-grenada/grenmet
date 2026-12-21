"use client";

import { RouteErrorContent } from "@/components/route-error-content";

// Inside the admin shell: it already has the skip link and the main landmark.
export default function ConsoleError(
  props: Readonly<{ error: Error & { digest?: string }; retry: () => void }>
) {
  return <RouteErrorContent {...props} />;
}
