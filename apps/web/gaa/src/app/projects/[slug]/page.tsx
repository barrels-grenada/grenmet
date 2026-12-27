import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MdxContent } from "@/components/mdx-content";
import { PageHeader } from "@/components/page-header";
import { ProjectStatus } from "@/components/project-status";
import { getProject, getProjects } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";

interface Props {
  readonly params: Promise<{ slug: string }>;
}

export const dynamicParams = false;

export function generateStaticParams() {
  return getProjects().map((project) => ({ slug: project.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const project = getProject(slug);
  return project
    ? pageMetadata({
        title: project.title,
        description: project.summary,
        path: `/projects/${slug}`,
      })
    : {};
}

export default async function ProjectPage({ params }: Props) {
  const { slug } = await params;
  const project = getProject(slug);
  if (!project) {
    notFound();
  }
  return (
    <>
      <PageHeader
        back={{ href: "/projects", label: "Projects and development" }}
        lead={project.summary}
        title={project.title}
      >
        <div className="mt-6">
          <ProjectStatus status={project.status} year={project.year} />
        </div>
      </PageHeader>
      <div className="mx-auto max-w-7xl px-4 py-10 lg:px-8 lg:py-16">
        <MdxContent code={project.body} />
      </div>
    </>
  );
}
