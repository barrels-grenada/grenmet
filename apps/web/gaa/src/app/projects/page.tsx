import { PageHeader } from "@/components/page-header";
import { ProjectList } from "@/components/project-list";
import { getProjects } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";

const title = "Projects and development";
const lead =
  "Work on Grenada’s airports: what is under way, what has been completed, and the plan for the next 30 years.";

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
