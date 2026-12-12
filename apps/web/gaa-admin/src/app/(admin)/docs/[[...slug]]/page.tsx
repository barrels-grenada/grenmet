import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocsMdxContent } from "@/components/docs/docs-mdx-content";
import { DocsPageList } from "@/components/docs/docs-page-list";
import { docsPages, findDocsPage } from "@/lib/docs/pages";

// GMS and GAA staff documentation (#2908). Owner: GAA/GMS. The sign-in gate is
// (admin)/layout.tsx: no per-page auth code.

interface PageProps {
  params: Promise<{ slug?: string[] }>;
}

export const dynamicParams = false;

export function generateStaticParams() {
  return docsPages.map((page) => ({
    slug: page.path === "index" ? undefined : page.path.split("/"),
  }));
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const page = findDocsPage((await params).slug);
  if (!page) {
    return {};
  }
  return { title: page.title, description: page.description };
}

export default async function DocsPage({ params }: PageProps) {
  const { slug } = await params;
  const page = findDocsPage(slug);
  if (!page) {
    notFound();
  }
  return (
    <div className="p-4 md:p-6">
      <DocsMdxContent path={page.path} />
      {page.path === "index" && <DocsPageList />}
    </div>
  );
}
