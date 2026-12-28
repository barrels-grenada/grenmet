import { PageHeader } from "@/components/page-header";
import { ProjectList } from "@/components/project-list";
import { getProjects } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";

const title = "Projects and development";
const lead =
  "Upgrades of Grenada’s airports: what has been completed, what was planned in 2025, and the long-term plan.";

export const metadata = pageMetadata({
  title,
  description: lead,
  path: "/projects",
});

export default function ProjectsPage() {
  return (
    <>
      <PageHeader lead={lead} title={title} />
      <div className="mx-auto max-w-7xl px-4 py-10 lg:px-8 lg:py-16">
        <ProjectList heading="h2" projects={getProjects()} />
      </div>
    </>
  );
}
