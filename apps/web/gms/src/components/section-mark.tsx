"use client";

import { usePathname } from "next/navigation";
import { sectionIcon } from "@/components/section-icon";

/** The section's symbol, large, in the sun's orange, in the corner of the page's band. */
export function SectionMark() {
  const section = usePathname()?.split("/")[1] ?? "";
  const Icon = sectionIcon(`/${section}`);
  if (!Icon) return null;
  return (
    <Icon
      aria-hidden="true"
      // Orange is also a warning level, so the alerts pages keep the blue.
      className={`${section === "alerts" ? "text-gm-sky/50" : "text-gm-icon-sun/70"} pointer-events-none absolute right-0 bottom-3 size-16 sm:size-20 lg:size-24 print:hidden`}
      strokeWidth={1.25}
    />
  );
}
