import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocsMdxContent } from "@/components/docs/docs-mdx-content";
import { DocsPager, OnThisPage } from "@/components/docs/docs-page-aside";
import { docsPages, findDocsPage } from "@/lib/docs/pages";
import { docsHeadings } from "@/lib/docs/search-index";

// GMS and GAA staff documentation (#2908). Owner: GAA/GMS. The sign-in gate is
// (docs)/layout.tsx: no per-page auth code.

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
  // The front page is named after the area itself; no suffix twice.
  const title = page.path === "index" ? { absolute: page.title } : page.title;
  return { title, description: page.description };
}

export default async function DocsPage({ params }: PageProps) {
  const { slug } = await params;
  const page = findDocsPage(slug);
  if (!page) {
    notFound();
  }
  return (
    <div className="flex items-start gap-10">
      <div className="max-w-[68ch] min-w-0 flex-1">
        <DocsMdxContent path={page.path} />
        <DocsPager path={page.path} />
      </div>
      <OnThisPage headings={docsHeadings(page.path)} />
    </div>
  );
}
