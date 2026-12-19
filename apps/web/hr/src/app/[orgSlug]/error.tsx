"use client";

import { RouteErrorContent } from "@/components/route-error-content";

// Inside `[orgSlug]/layout.tsx`: the shell (or its plain frame) owns `main`.
export default function OrganisationError(props: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return <RouteErrorContent {...props} />;
}
