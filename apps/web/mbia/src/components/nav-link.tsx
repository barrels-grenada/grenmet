import type { Route } from "next";
import Link from "next/link";
import type { ComponentProps } from "react";

/**
 * A link from `lib/nav.ts`. A place on the home page is a plain link: the
 * journey there follows the browser's own `hashchange`, which the router of
 * Next.js does not send.
 */
export function NavLink({
  href,
  ...props
}: Omit<ComponentProps<"a">, "href"> & { href: string }) {
  if (href.startsWith("/#")) {
    return <a href={href} {...props} />;
  }
  return <Link href={href as Route} {...props} />;
}
