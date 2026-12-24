import { Logo } from "@barrelsgd/gms/components/logo";
import { buttonVariants } from "@barrelsgd/ui/components/ui/button";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import { cn } from "@barrelsgd/ui/lib/utils";
import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { DocsCollection } from "@/lib/docs/chapters";
import { docsPageHref } from "@/lib/docs/pages";
import type { DocsSearchPage } from "@/lib/docs/search";
import { DocsFocus } from "./docs-focus";
import { DocsMobileNav } from "./docs-mobile-nav";
import { DocsNav } from "./docs-nav";
import { DocsSearch } from "./docs-search";

// Paper: no frame, dark text whatever the theme, and page margins (the app's
// own print rules set none, for the document desk). Rendered by this layout
// only, so it leaves with it.
const PRINT_STYLES = `@media print {
  @page { size: auto; margin: 16mm; }
  :root.dark {
    --background: var(--gm-surface-page);
    --foreground: var(--gm-text-primary);
    --card: var(--gm-surface-page);
    --card-foreground: var(--gm-text-primary);
    --primary: var(--gm-text-primary);
    --muted: var(--gm-surface-muted);
    --muted-foreground: var(--gm-text-secondary);
    --border: var(--gm-border);
    color-scheme: light;
  }
  h1, h2, h3 { break-after: avoid; }
}`;

/** The documentation frame: a slim top bar, the page menu and the page. */
export function DocsShell({
  children,
  collections,
  searchIndex,
}: {
  children: ReactNode;
  collections: DocsCollection[];
  searchIndex: DocsSearchPage[];
}) {
  return (
    <div className="bg-background text-foreground min-h-dvh">
      <style>{PRINT_STYLES}</style>
      <SkipLink className="print:hidden" />
      <DocsFocus />
      <header className="bg-background sticky top-0 z-30 border-b print:hidden">
        <div className="mx-auto flex h-14 max-w-[90rem] items-center gap-2 px-2 sm:gap-4 sm:px-4">
          <DocsMobileNav collections={collections} />
          <Link
            className="flex min-w-0 items-center gap-2"
            href={docsPageHref("index")}
          >
            <span className="shrink-0 sm:hidden">
              <Logo className="size-7" variant="icon" />
            </span>
            <span className="hidden sm:block">
              <Logo className="h-7 w-auto" priority variant="primary" />
            </span>
            <span className="line-clamp-2 text-sm leading-4 font-semibold sm:border-l sm:pl-3">
              Met Office Resource Centre
            </span>
          </Link>
          <div className="ml-auto flex items-center gap-1 sm:gap-2">
            <DocsSearch index={searchIndex} />
            <Link
              aria-label="Back to the portal"
              className={cn(buttonVariants({ variant: "ghost" }), "h-10 gap-1")}
              href="/"
            >
              <ArrowLeftIcon aria-hidden="true" />
              <span className="sm:hidden">Portal</span>
              <span className="hidden sm:inline">Back to the portal</span>
            </Link>
          </div>
        </div>
      </header>
      <div className="mx-auto flex max-w-[90rem] items-start">
        <aside className="sticky top-14 hidden h-[calc(100dvh-3.5rem)] w-72 shrink-0 overflow-y-auto overscroll-contain border-r px-3 pt-4 lg:block print:hidden">
          <DocsNav collections={collections} />
        </aside>
        <main
          className="min-w-0 flex-1 px-4 py-6 outline-none md:px-10 md:py-8 print:p-0"
          id={MAIN_CONTENT_ID}
          tabIndex={-1}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
