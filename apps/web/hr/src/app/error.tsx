"use client";

import { RootLandmark } from "@/components/root-skip-link";
import { RouteErrorContent } from "@/components/route-error-content";

// Renders inside the root layout, with no shell: it draws its own landmark.
export default function RouteError(props: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <RootLandmark>
      <RouteErrorContent {...props} />
    </RootLandmark>
  );
}
