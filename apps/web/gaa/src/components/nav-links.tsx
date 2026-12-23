"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { NavItem } from "@/lib/sections";
import { currentMark } from "@/lib/sections";

/** The site's sections, in the header (row) and in the phone menu (stack). */
export function NavLinks({
  items,
  layout,
  onNavigate,
}: {
  readonly items: readonly NavItem[];
  readonly layout: "row" | "stack";
  readonly onNavigate?: () => void;
}) {
  const pathname = usePathname();
  return (
    <ul
      className={cn(
        layout === "row" ? "flex items-center" : "divide-gaa-rule divide-y"
      )}
    >
      {items.map((item) => {
        const current = currentMark(pathname, item.href);
        return (
          <li key={item.href}>
            <Link
              aria-current={current}
              className={cn(
                "text-gaa-navy focus-visible:ring-ring flex min-h-11 items-center rounded-md outline-none focus-visible:ring-2",
                layout === "row"
                  ? "decoration-gaa-gold px-2.5 text-sm font-medium whitespace-nowrap decoration-2 underline-offset-8 hover:underline"
                  : "px-2 py-3 text-base font-medium",
                current && (layout === "row" ? "underline" : "font-bold")
              )}
              href={item.href}
              onClick={onNavigate}
            >
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
