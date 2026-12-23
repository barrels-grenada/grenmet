"use client";

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@barrelsgd/ui/components/ui/breadcrumb";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment } from "react";
import { breadcrumbTrail } from "@/lib/breadcrumbs";

/**
 * Where a page belongs, on the navy band above its title: the section, large
 * enough to tap, then the group. The page itself is not repeated, its title
 * stands right below. Derived from NAV_SECTIONS (see `breadcrumbTrail`), so it
 * always follows the navigation.
 */
export function SiteBreadcrumbs() {
  const above = breadcrumbTrail(usePathname()).filter(
    ({ current }) => !current
  );
  // Two steps fit a phone's width: the section, and what this page sits in.
  const trail = above.length > 2 ? [above[0], above.at(-1)] : above;

  return (
    <div
      className={`gm-band text-gm-text-inverse ${trail.length > 0 ? "pt-2 lg:pt-5" : "pt-4 sm:pt-6 lg:pt-10"}`}
    >
      {trail.length > 0 && (
        <Breadcrumb>
          <BreadcrumbList className="text-body leading-body text-gm-text-inverse">
            {trail
              .flatMap((crumb) => crumb ?? [])
              .map((crumb, index) => (
                <Fragment key={`${crumb.href}-${crumb.label}`}>
                  {index > 0 && (
                    <BreadcrumbSeparator className="text-gm-accent" />
                  )}
                  <BreadcrumbItem>
                    <BreadcrumbLink
                      className={`hover:text-gm-accent focus-visible:ring-gm-accent inline-flex min-h-11 items-center rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 ${
                        index === 0
                          ? "text-body-base leading-body-base text-gm-accent font-bold"
                          : "text-gm-text-inverse font-medium"
                      }`}
                      render={<Link href={crumb.href as Route} />}
                    >
                      {crumb.label}
                    </BreadcrumbLink>
                  </BreadcrumbItem>
                </Fragment>
              ))}
          </BreadcrumbList>
        </Breadcrumb>
      )}
    </div>
  );
}
