import type { Route } from "next";
import Link from "next/link";
import { ProjectStatus } from "@/components/project-status";
import type { Project } from "@/lib/content";

export function ProjectList({
  projects,
  heading: Heading,
}: {
  readonly projects: readonly Project[];
  readonly heading: "h2" | "h3";
}) {
  return (
    <ul className="divide-gaa-rule divide-y">
      {projects.map((project) => (
        <li
          className="relative grid gap-x-8 gap-y-3 py-6 first:pt-0 last:pb-0 sm:grid-cols-[11rem_1fr]"
          key={project.slug}
        >
          <ProjectStatus status={project.status} year={project.year} />
          <div>
            <Heading className="font-display text-xl leading-snug font-bold">
              <Link
                className="text-gaa-navy focus-visible:after:ring-ring underline-offset-4 outline-none after:absolute after:inset-0 after:rounded-sm hover:underline focus-visible:after:ring-2"
                href={`/projects/${project.slug}` as Route}
              >
                {project.title}
              </Link>
            </Heading>
            <p className="text-gaa-muted mt-2 max-w-prose leading-relaxed">
              {project.summary}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}
