import { cn } from "@barrelsgd/ui/lib/utils";
import type { Route } from "next";
import Link from "next/link";
import { ProjectStatus } from "@/components/project-status";
import type { Project } from "@/lib/content";

/** The colour says what the words say: finished work, a dated plan, a long plan. */
const FIELD: Record<Project["status"], string> = {
  completed: "on-dark bg-gaa-blue text-white",
  planned: "bg-gaa-sky text-gaa-ink",
  "long-term": "bg-gaa-gold text-gaa-navy-ink",
};

export function ProjectPanels({
  projects,
  heading: Heading,
}: {
  readonly projects: readonly Project[];
  readonly heading: "h2" | "h3";
}) {
  return (
    <ul>
      {projects.map(({ panel, slug, status, year }) => (
        <li className={FIELD[status]} key={slug}>
          <div className="mx-auto grid max-w-[85rem] gap-x-8 gap-y-7 px-5 py-11 md:grid-cols-[1.1fr_1fr] md:pt-16 md:pb-[4.5rem] lg:grid-cols-2 lg:gap-x-14">
            <div>
              <ProjectStatus
                status={status}
                // The large sign already says it.
                year={String(year) === panel.sign ? undefined : year}
              />
              <p className="font-display text-giant mt-5 font-extrabold">
                {panel.sign}
                {panel.unit ? (
                  <span className="mt-[0.16em] block text-[0.2em] leading-none tracking-[-0.045em]">
                    {panel.unit}
                  </span>
                ) : null}
              </p>
            </div>
            <div>
              <Heading className="font-display text-[clamp(1.8125rem,3.2vw,3rem)] leading-[1.06] font-extrabold tracking-[-0.04em]">
                {panel.title}
              </Heading>
              <p className="mt-4 max-w-[48ch] text-lg">{panel.text}</p>
              {panel.points.length > 0 ? (
                <ul className="mt-6 border-t border-current">
                  {panel.points.map((point) => (
                    <li
                      className="border-b border-current/40 py-3 font-semibold"
                      key={point}
                    >
                      {point}
                    </li>
                  ))}
                </ul>
              ) : null}
              <Link
                className={cn(
                  "inline-flex min-h-11 items-center font-bold underline decoration-2 underline-offset-[5px]",
                  panel.points.length > 0 ? "mt-4" : "mt-2"
                )}
                href={`/projects/${slug}` as Route}
              >
                {panel.link}
              </Link>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
