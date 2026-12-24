"use client";
import type { Route } from "next";

import Link from "next/link";
import type { ComponentProps, MouseEvent, ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { cn } from "@/lib/utils";

/**
 * The hero's selected tab (`now` or a `YYYY-MM-DD` day), held on the client so
 * switching tabs is instant: every tab's panel is already on the page, so no
 * server round trip is needed. Each tab stays a real link, so opening one in a
 * new tab, sharing it, or loading it without JavaScript still shows that day.
 */
interface HeroSelection {
  select: (slug: string, href: string) => void;
  selected: string;
}

const HeroSelectionContext = createContext<HeroSelection | null>(null);

function useHeroSelection(): HeroSelection {
  const context = useContext(HeroSelectionContext);
  if (!context) {
    throw new Error("Hero tabs must be inside a HeroSelectionProvider");
  }
  return context;
}

export function HeroSelectionProvider({
  children,
  initial,
}: {
  children: ReactNode;
  /** The tab the server rendered for this URL. */
  initial: string;
}) {
  const [selected, setSelected] = useState(initial);
  const [seen, setSeen] = useState(initial);
  // A navigation that lands on a different day resets the selection.
  if (initial !== seen) {
    setSeen(initial);
    setSelected(initial);
  }
  const select = useCallback((slug: string, href: string) => {
    setSelected(slug);
    // Keep the address bar and shared links in step without a navigation.
    window.history.replaceState(null, "", href);
  }, []);
  const value = useMemo(() => ({ select, selected }), [select, selected]);
  return (
    <HeroSelectionContext.Provider value={value}>
      {children}
    </HeroSelectionContext.Provider>
  );
}

type TabLinkProps = Omit<
  ComponentProps<typeof Link>,
  "aria-current" | "className" | "href" | "onClick" | "scroll"
> & {
  children: ReactNode;
  className: string;
  /** Added to `className` while this tab is selected. */
  currentClassName: string;
  href: string;
  /** Added to `className` while another tab is selected. */
  idleClassName: string;
  slug: string;
};

/**
 * The lighter column behind the selected tab. It slides to the next tab, so the
 * eye follows the choice; the tabs are equal columns, so one step is its own
 * width. Decorative: the tab itself carries `aria-current`.
 */
export function TabHighlight({
  className,
  slugs,
}: {
  className: string;
  /** Every tab in order. */
  slugs: string[];
}) {
  const { selected } = useHeroSelection();
  const index = slugs.indexOf(selected);
  if (index === -1) return null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "ease-ui-move pointer-events-none absolute inset-y-0 left-0 -z-10 transition-transform duration-200 motion-reduce:transition-none",
        className
      )}
      style={{
        transform: `translateX(${index * 100}%)`,
        width: `${100 / slugs.length}%`,
      }}
    />
  );
}

/** A tab link that selects its panel on a plain click and otherwise behaves as a link. */
export function TabLink({
  children,
  className,
  currentClassName,
  href,
  idleClassName,
  slug,
  ...rest
}: TabLinkProps) {
  const { select, selected } = useHeroSelection();
  const current = selected === slug;

  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    const modified =
      event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
    if (event.defaultPrevented || event.button !== 0 || modified) {
      return;
    }
    event.preventDefault();
    select(slug, href);
  }

  return (
    <Link
      aria-current={current ? "page" : undefined}
      className={cn(className, current ? currentClassName : idleClassName)}
      href={href as Route}
      onClick={onClick}
      scroll={false}
      {...rest}
    >
      {children}
    </Link>
  );
}

/**
 * Every tab's panel, stacked in one grid cell so the cell is as tall as the
 * tallest panel and the page never jumps when a tab changes. Only the selected
 * panel is visible: the others keep their space with `visibility: hidden`,
 * which also takes them out of the tab order and the accessibility tree
 * (`aria-hidden` says so for assistive tech that reads the DOM directly).
 * The selected panel falls back to the first one.
 */
export function ByTab({ panels }: { panels: Record<string, ReactNode> }) {
  const { selected } = useHeroSelection();
  const shown =
    panels[selected] === undefined ? Object.keys(panels)[0] : selected;
  return (
    <div className="grid min-w-0">
      {Object.entries(panels).map(([slug, panel]) => {
        const current = slug === shown;
        return (
          <div
            aria-hidden={current ? undefined : true}
            className={cn(
              "col-start-1 row-start-1 min-w-0 *:h-full",
              current
                ? "motion-safe:animate-in motion-safe:fade-in-0 visible motion-safe:duration-200"
                : "invisible"
            )}
            key={slug}
          >
            {panel}
          </div>
        );
      })}
    </div>
  );
}
