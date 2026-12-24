import { ArrowRightIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * A full-bleed band on the home page: kicker, condensed uppercase heading,
 * optional onward link on the title's line, then content in the page column. Bands alternate
 * white and `gm-surface` so sections separate without borders.
 */
export function HomeSection({
  children,
  intro,
  kicker,
  link,
  title,
  tone = "page",
}: {
  children: React.ReactNode;
  intro?: string;
  kicker: string;
  link?: { href: string; label: string };
  title: string;
  tone?: "page" | "surface";
}) {
  return (
    <section
      aria-label={title}
      className={cn(
        "py-4 md:py-6 lg:py-12",
        tone === "surface" ? "bg-gm-surface" : "bg-background"
      )}
    >
      <div className="ui-column">
        <div className="mb-3 sm:mb-5">
          <p className="ui-kicker text-gm-sky-ink flex items-center gap-2 sm:mb-1">
            <span
              aria-hidden="true"
              className="bg-gm-icon-sun h-0.75 w-5 shrink-0 rounded-full"
            />
            {kicker}
          </p>
          {/* The onward link sits on the title's line; beside a long title on a
              phone it moves under it, so the title keeps the full width. */}
          <div className="flex flex-wrap items-end justify-between gap-x-3 sm:flex-nowrap">
            <h2 className="font-gm-heading max-sm:text-heading-base max-sm:leading-heading-base sm:text-gm-display text-gm-heading min-w-0 font-bold tracking-wide text-balance uppercase">
              {title}
            </h2>
            {link && (
              <Link
                className="ui-tap text-body-sm text-gm-blue-ink leading-body-sm sm:text-body sm:leading-body mb-1 flex shrink-0 items-center gap-1 font-semibold hover:underline"
                href={link.href as Route}
              >
                {link.label}
                <ArrowRightIcon aria-hidden="true" className="size-4" />
              </Link>
            )}
          </div>
          {intro && (
            <p className="text-body-base text-gm-text-secondary leading-body-base mt-2 max-w-prose">
              {intro}
            </p>
          )}
        </div>
        {children}
      </div>
    </section>
  );
}

/** The rounded, bordered card every home section is built from. */
export const HOME_CARD = "ui-card p-4 sm:p-4 lg:p-5";

/** One card in the From the Desk row: most of a phone screen, a fixed width on tablets (two and a glimpse of the third), one grid column on desktops. */
export const DESK_CARD_ITEM =
  "relative w-[85%] shrink-0 snap-start sm:w-[22rem] lg:w-auto lg:min-w-0";
