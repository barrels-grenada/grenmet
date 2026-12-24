import { MdxContent } from "@/components/mdx-content";
import { PageHeader } from "@/components/page-header";
import { getPage } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";

const page = getPage("privacy");

export const metadata = pageMetadata({
  title: page.title,
  description: page.lead,
  path: "/privacy",
});

export default function PrivacyPage() {
  return (
    <>
      <PageHeader lead={page.lead} title={page.title} />
      <div className="mx-auto max-w-7xl px-4 py-10 lg:px-8 lg:py-16">
        <MdxContent code={page.body} />
      </div>
    </>
  );
}
