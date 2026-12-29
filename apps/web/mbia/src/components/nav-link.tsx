"use client";

import type { Route } from "next";
import Link from "next/link";
import type { ComponentProps, MouseEvent } from "react";
import { onHomePlaceClick } from "@/lib/home-place";

/**
 * A link from `lib/nav.ts`, or to the first page. On the first page itself it
 * moves to the place without a new page (`lib/home-place.ts`). From another page
 * a place is a plain link: the journey follows the address of the loaded page.
 */
export function NavLink({
  href,
  onClick,
  ...props
}: Omit<ComponentProps<"a">, "href"> & { href: string }) {
  if (href !== "/" && !href.startsWith("/#")) {
    return <Link href={href as Route} onClick={onClick} {...props} />;
  }
  const onHomeClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    onHomePlaceClick(event, href);
  };
  if (href === "/") {
    return <Link href="/" onClick={onHomeClick} {...props} />;
  }
  return <a href={href} onClick={onHomeClick} {...props} />;
}
