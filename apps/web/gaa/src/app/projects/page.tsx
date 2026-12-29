import { PageHeader } from "@/components/page-header";
import { ProjectPanels } from "@/components/project-panels";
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
      <div className="pt-10 lg:pt-16">
        <ProjectPanels heading="h2" projects={getProjects()} />
      </div>
    </>
  );
}
