"use client";

import { NotFoundContent } from "@/components/not-found-content";
import { RootLandmark } from "@/components/root-skip-link";

// Renders in the root layout, with no shell: it draws its own landmark.
export default function NotFound() {
  return (
    <RootLandmark>
      <NotFoundContent />
    </RootLandmark>
  );
}
