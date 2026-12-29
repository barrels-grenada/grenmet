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
    <ul className={cn(layout === "row" && "flex items-center")}>
      {items.map((item) => {
        const current = currentMark(pathname, item.href);
        return (
          <li
            className={cn(layout === "stack" && "border-b border-white/35")}
            key={item.href}
          >
            <Link
              aria-current={current}
              className={cn(
                "decoration-gaa-gold flex items-center hover:underline",
                layout === "row"
                  ? "min-h-12 px-3.5 font-semibold whitespace-nowrap decoration-2 underline-offset-8"
                  : "font-display min-h-16 text-[2rem] leading-tight font-extrabold tracking-[-0.035em] decoration-4 underline-offset-[6px]",
                current && "underline"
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
