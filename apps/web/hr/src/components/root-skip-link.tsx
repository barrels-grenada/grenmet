"use client";

import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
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
export function isOrganisationPath(pathname: string): boolean {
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

/**
 * The landmark for the root not-found and error pages, which can render with
 * no shell around them. Organisation paths have their skip link hidden by
 * `RootSkipLink`, so this frame draws one there; elsewhere the root link shows.
 * Either way a keyboard user meets one skip link and one `main#main-content`.
 */
export function RootLandmark({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <>
      {isOrganisationPath(pathname) ? <SkipLink /> : null}
      <main
        className="mx-auto w-full max-w-xl p-6 outline-none"
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
      >
        {children}
      </main>
    </>
  );
}
