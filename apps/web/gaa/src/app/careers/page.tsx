import { Button } from "@barrelsgd/ui/components/ui/button";
import { notFound } from "next/navigation";
import { MdxContent } from "@/components/mdx-content";
import { PageHeader } from "@/components/page-header";
import { PositionList } from "@/components/position-list";
import { SplitSection } from "@/components/split-section";
import { getPage } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";
import { shown } from "@/lib/shown";
import { CONTACT } from "@/lib/site";

const page = getPage("careers");

export const metadata = pageMetadata({
  title: page.title,
  description: page.lead,
  path: "/careers",
});

export default function CareersPage() {
  if (!shown.careers) {
    notFound();
  }
  return (
    <>
      <PageHeader lead={page.lead} title={page.title} />
      <SplitSection title="Positions">
        <PositionList positions={page.positions} />
      </SplitSection>
      <div className="border-gaa-rule border-t">
        <SplitSection title="Ask about working here">
          <MdxContent code={page.body} />
          <Button asChild className="mt-6" size="touch">
            <a href={`mailto:${CONTACT.email}`}>Email {CONTACT.email}</a>
          </Button>
        </SplitSection>
      </div>
    </>
  );
}
