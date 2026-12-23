"use client";

import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@barrelsgd/ui/components/ui/command";
import { FileTextIcon } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import type { SearchArticle } from "@/lib/search";
import { buildSearchIndex, searchIndex } from "@/lib/search";

/** Shown before anything is typed. Finished pages only. */
const QUICK_LINKS = [
  "/alerts",
  "/weather",
  "/marine/forecast",
  "/marine/tides",
];

/** Published articles for search; an empty list whenever the feed fails. */
async function loadArticles(): Promise<SearchArticle[]> {
  try {
    const response = await fetch("/api/search");
    if (!response.ok) {
      return [];
    }
    const body = (await response.json()) as { articles?: SearchArticle[] };
    return body.articles ?? [];
  } catch {
    return [];
  }
}

/**
 * The search dialog: every menu page plus published CMS articles, ranked
 * locally (`searchIndex`). Articles load on first open; if the CMS is down,
 * pages are still searchable. `SiteSearch` fetches this file on first use, so
 * the dialog and command-list code stay out of every page's first load.
 */
export function SiteSearchDialog({
  onOpenChange,
  open,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [articles, setArticles] = useState<SearchArticle[] | null>(null);

  useEffect(() => {
    if (!open || articles !== null) {
      return;
    }
    // loadArticles() returns an empty list on failure, so it never rejects.
    void loadArticles().then(setArticles);
  }, [open, articles]);

  const index = useMemo(() => buildSearchIndex(articles ?? []), [articles]);
  const results = useMemo(() => searchIndex(index, query), [index, query]);
  const quick = useMemo(
    () => index.filter((entry) => QUICK_LINKS.includes(entry.href)),
    [index]
  );

  const go = (href: string) => {
    onOpenChange(false);
    setQuery("");
    router.push(href as Route);
  };

  const shown = query.trim() ? results : quick;

  return (
    <CommandDialog
      // Phones and tablets: at the top, so the keyboard never covers the results.
      className="motion-safe:data-open:slide-in-from-top-4 top-2 max-w-[calc(100%-1rem)] motion-safe:duration-200 sm:max-w-lg lg:top-1/4"
      description="Search pages, forecasts and articles"
      onOpenChange={onOpenChange}
      open={open}
      title="Search the GMS website"
    >
      {/* Our own ranking (searchIndex), so cmdk must not filter. */}
      <Command label="Search the GMS website" shouldFilter={false}>
        <CommandInput
          className="text-body-base leading-body-base h-11"
          onValueChange={setQuery}
          placeholder="Search forecasts, places, topics…"
          value={query}
        />
        <CommandList className="max-h-[min(24rem,60dvh)]">
          <CommandEmpty className="text-body leading-body py-6 text-center">
            No pages match “{query}”.
          </CommandEmpty>
          {shown.length > 0 && (
            <CommandGroup heading={query.trim() ? "Results" : "Popular"}>
              {shown.map((entry) => (
                <CommandItem
                  className="flex min-h-11 items-start gap-3 py-1.5"
                  key={entry.href}
                  onSelect={() => go(entry.href)}
                  value={entry.href}
                >
                  {entry.kind === "article" && (
                    <FileTextIcon
                      aria-hidden="true"
                      className="text-gm-sky-ink mt-0.5 size-4"
                    />
                  )}
                  <span className="flex min-w-0 flex-col">
                    <span className="text-body text-gm-heading leading-body font-semibold">
                      {entry.title}
                    </span>
                    <span className="text-body-sm text-gm-text-secondary leading-body-sm truncate">
                      {entry.section}
                      {entry.planned ? " · coming soon" : ""} ·{" "}
                      {entry.description}
                    </span>
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
