import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { LinkList } from "@/components/pages/link-list";
import { PageSection } from "@/components/pages/page-section";
import {
  isComing,
  NAV_SECTIONS,
  PUBLIC_NAV_SECTIONS,
  sectionLinks,
} from "@/lib/nav-sections";

/**
 * Landing page for a navigation section that has no hand-built index: the
 * section's blurb, then the public menu groups. Links marked Coming follow
 * in their original menu order.
 */
export function SectionIndex({ href }: { href: string }) {
  const section = NAV_SECTIONS.find((entry) => entry.href === href);
  if (!section) {
    notFound();
  }
  const available = PUBLIC_NAV_SECTIONS.find((entry) => entry.href === href);
  const coming = sectionLinks(section).filter(isComing);
  return (
    <>
      <PageHeader description={section.blurb} title={section.label} />
      {available?.groups.map((group) => (
        <PageSection heading={group.heading} key={group.heading}>
          <LinkList links={group.links} />
        </PageSection>
      ))}
      {coming.length > 0 && (
        <PageSection heading="Coming soon">
          <LinkList
            links={coming.map((link) => ({ ...link, meta: "Coming" }))}
          />
        </PageSection>
      )}
    </>
  );
}
