"use client";

import { SkipLink } from "@barrelsgd/ui/components/ui/skip-link";
import { usePathname } from "next/navigation";

/** First path segments that are not an organisation: no admin shell there. */
const NOT_AN_ORGANISATION = new Set([
  "api",
  "auth",
  "csp-report",
  "runtime-env.js",
  "signin",
]);

/** Organisation pages draw the admin shell (or its plain frame), each with a skip link. */
function isOrganisationPath(pathname: string): boolean {
  const first = pathname.split("/")[1] ?? "";
  return first !== "" && !NOT_AN_ORGANISATION.has(first);
}

/**
 * The page-wide "Skip to content" link. Organisation pages carry their own (the
 * admin shell's), so it steps aside there and keyboard users meet only one.
 */
export function RootSkipLink() {
  const pathname = usePathname();
  return isOrganisationPath(pathname) ? null : <SkipLink />;
}
