"use client";

import { Search } from "@barrelsgd/ui/lib/icons";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { FormEvent } from "react";
import { useId, useState } from "react";
import { searchAccount } from "@/lib/account-search";

/**
 * The wide rounded search box on the home page. It filters a static index of
 * sections and settings in the browser and links to each match. The result
 * list floats under the box, so typing shifts nothing.
 */
export function AccountSearch({ className }: { readonly className?: string }) {
  const [query, setQuery] = useState("");
  const router = useRouter();
  const listId = useId();
  const results = searchAccount(query);
  const searching = query.trim().length > 0;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const first = results[0];
    if (first) {
      router.push(first.href as Route);
    }
  }

  return (
    <search className={cn("relative w-full", className)}>
      <form onSubmit={onSubmit}>
        <div className="border-border bg-card focus-within:ring-ring flex h-12 items-center gap-3 rounded-full border px-4 focus-within:ring-2">
          <Search
            aria-hidden="true"
            className="text-muted-foreground size-5 shrink-0"
          />
          <input
            aria-controls={searching ? listId : undefined}
            aria-label="Search your Barrels account"
            autoComplete="off"
            className="placeholder:text-muted-foreground h-full min-w-0 flex-1 bg-transparent text-base outline-none"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search your Barrels account"
            type="search"
            value={query}
          />
        </div>
      </form>
      {searching ? (
        <ul
          className="border-border bg-popover text-popover-foreground absolute inset-x-0 top-14 z-20 max-h-72 overflow-y-auto rounded-2xl border p-2 shadow-lg"
          id={listId}
        >
          {results.length > 0 ? (
            results.map((entry) => (
              <li key={`${entry.href}-${entry.title}`}>
                <Link
                  className="hover:bg-muted focus-visible:ring-ring flex min-h-11 items-center rounded-xl px-3 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none"
                  href={entry.href as Route}
                >
                  {entry.title}
                </Link>
              </li>
            ))
          ) : (
            <li className="text-muted-foreground px-3 py-3 text-sm">
              Nothing matches "{query.trim()}".
            </li>
          )}
        </ul>
      ) : null}
    </search>
  );
}
