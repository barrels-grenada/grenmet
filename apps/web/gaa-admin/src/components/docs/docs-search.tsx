"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
} from "@barrelsgd/ui/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@barrelsgd/ui/components/ui/dialog";
import { SearchIcon } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { DocsSearchPage } from "@/lib/docs/search";
import { searchDocs } from "@/lib/docs/search";
import { focusPage } from "./docs-focus";

/** Search over the documentation's titles, headings and text (Ctrl or ⌘ K). */
export function DocsSearch({ index }: { index: DocsSearchPage[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const chose = useRef(false);
  const results = searchDocs(index, query);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const change = (next: boolean) => {
    if (next) {
      chose.current = false;
      setQuery("");
    }
    setOpen(next);
  };

  let status = "Type a word, such as “watch” or “roster”.";
  if (query.trim()) {
    status =
      results.length === 0
        ? "No pages match. Try a shorter or different word."
        : `${results.length} ${results.length === 1 ? "page" : "pages"} found`;
  }

  return (
    <Dialog onOpenChange={change} open={open}>
      <DialogTrigger
        render={
          <Button
            aria-keyshortcuts="Control+K Meta+K"
            aria-label="Search documentation"
            className="h-10 min-w-10 justify-start gap-2 sm:w-56"
            variant="outline"
          />
        }
      >
        <SearchIcon aria-hidden="true" />
        <span className="hidden sm:inline">Search documentation</span>
      </DialogTrigger>
      <DialogContent
        className="top-4 max-w-[calc(100%-2rem)] translate-y-0 gap-2 p-2 sm:top-24 sm:max-w-xl"
        finalFocus={() => (chose.current ? focusPage() : true)}
      >
        <DialogTitle className="px-2 pt-1">Search documentation</DialogTitle>
        <Command label="Search documentation" shouldFilter={false}>
          <CommandInput
            className="text-base sm:text-sm"
            onValueChange={setQuery}
            placeholder="Search titles and text"
            value={query}
          />
          <p
            className="text-muted-foreground px-2 pt-2 pb-1 text-xs"
            role="status"
          >
            {status}
          </p>
          <CommandList className="max-h-[60dvh]" label="Search results">
            {results.map((result) => (
              <CommandItem
                className="flex-col items-start gap-0.5 py-2"
                key={result.href}
                onSelect={() => {
                  chose.current = true;
                  setOpen(false);
                  router.push(result.href as Route);
                }}
                value={result.href}
              >
                <span className="font-medium">{result.title}</span>
                {result.heading && (
                  <span className="text-xs">{result.heading}</span>
                )}
                <span className="text-muted-foreground line-clamp-2 text-xs break-words">
                  {result.excerpt}
                </span>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
