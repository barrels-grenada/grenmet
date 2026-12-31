import { cn } from "@barrelsgd/ui/lib/utils";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { ProjectStatus } from "@/components/project-status";
import type { Project } from "@/lib/content";

/** The colour says what the words say: finished work, a dated plan, a long plan. */
const LOOK: Record<
  Project["status"],
  { alt: string; field: string; photo: string }
> = {
  completed: {
    field: "bg-white",
    photo: "/images/departure-lounge.webp",
    alt: "Rows of blue seats in the departure hall",
  },
  planned: {
    field: "bg-gaa-coral",
    photo: "/images/herbert-a-blaize.webp",
    alt: "A propeller aircraft at Herbert A. Blaize Airport at sunset",
  },
  "long-term": {
    field: "bg-gaa-gold",
    photo: "/images/mbia-terminal-sea.webp",
    alt: "The terminal at Point Salines with the sea behind it",
  },
};

/** The projects as cards: a row to swipe on a phone, side by side from a tablet up. */
export function ProjectCards({
  projects,
}: {
  readonly projects: readonly Project[];
}) {
  return (
    <ul className="flex snap-x snap-mandatory scroll-px-5 [scrollbar-width:none] gap-3 overflow-x-auto px-5 pb-1 md:grid md:grid-cols-3 md:gap-4.5">
      {projects.map(({ panel, slug, status, year }) => {
        const look = LOOK[status];
        return (
          <li
            className={cn(
              "text-gaa-navy-ink w-[84%] shrink-0 snap-start overflow-hidden rounded-[2.125rem] md:w-auto md:rounded-[2.875rem]",
              look.field
            )}
            key={slug}
          >
            <Link
              className="group block h-full pb-5 [--focus-offset:-6px] [--focus-ring:var(--gaa-blue)]"
              href={`/projects/${slug}` as Route}
            >
              <Image
                alt={look.alt}
                className="h-50 w-full rounded-b-[50%_2.125rem] object-cover md:h-[clamp(12.5rem,21vw,18.75rem)]"
                height={480}
                src={look.photo}
                width={720}
              />
              <div className="px-5 pt-3.5 md:px-6.5">
                <ProjectStatus status={status} year={year} />
                <h3 className="font-display mt-1 text-[1.375rem] leading-[1.1] font-extrabold tracking-[-0.035em] text-balance md:text-[clamp(1.375rem,2.2vw,1.8125rem)]">
                  {panel.title}
                </h3>
                <p className="mt-1.5 text-[15px] leading-snug md:text-base">
                  {panel.text}
                </p>
                {panel.points.length > 0 ? (
                  <ul className="mt-2 list-disc pl-5 text-[15px] leading-snug md:text-base">
                    {panel.points.map((point) => (
                      <li key={point}>{point}</li>
                    ))}
                  </ul>
                ) : null}
                <p className="mt-2.5 font-bold underline decoration-2 underline-offset-[5px]">
                  {panel.link}
                </p>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
