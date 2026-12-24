"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import type { DocsCollection, DocsNavItem } from "@/lib/docs/chapters";

/** The menu: collections, their chapters and pages, the current one marked. */
export function DocsNav({
  collections,
  onNavigate,
}: {
  collections: DocsCollection[];
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const nav = useRef<HTMLElement>(null);
  const shown = useRef<string | null>(null);

  // On each page change, keep the current page in sight in the menu's own
  // scroll box, without moving the page.
  useEffect(() => {
    if (shown.current === pathname) {
      return;
    }
    shown.current = pathname;
    const box = nav.current?.parentElement;
    const current = nav.current?.querySelector<HTMLElement>(
      '[aria-current="page"]'
    );
    if (!(box && current)) {
      return;
    }
    const top =
      current.getBoundingClientRect().top - box.getBoundingClientRect().top;
    if (top < 0 || top > box.clientHeight - current.clientHeight) {
      box.scrollTop += top - box.clientHeight / 3;
    }
  }, [pathname]);

  const link = ({ href, label }: DocsNavItem) => {
    const current = pathname === href;
    return (
      <li key={href}>
        <Link
          aria-current={current ? "page" : undefined}
          className={cn(
            "block rounded-md border-l-2 px-3 py-2 text-sm leading-5 lg:py-1.5",
            current
              ? "border-primary bg-secondary text-foreground font-semibold"
              : "text-muted-foreground hover:bg-secondary hover:text-foreground border-transparent"
          )}
          href={href as Route}
          onClick={onNavigate}
        >
          {label}
        </Link>
      </li>
    );
  };

  return (
    <nav aria-label="Resource centre pages" className="pb-8" ref={nav}>
      <ul>{link({ href: "/docs", label: "Resource centre home" })}</ul>
      {collections.map((collection) => (
        <div key={collection.title}>
          <h2 className="text-foreground mt-6 border-t px-3 pt-4 text-sm font-semibold">
            {collection.title}
          </h2>
          {collection.chapters.map((chapter) => (
            <div key={chapter.title}>
              <h3 className="text-foreground mt-4 mb-1 px-3 text-xs font-semibold tracking-wide uppercase">
                {chapter.title}
              </h3>
              <ul>{chapter.items.map(link)}</ul>
            </div>
          ))}
        </div>
      ))}
    </nav>
  );
}
