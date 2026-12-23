import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { LinkList } from "@/components/pages/link-list";
import { PageSection } from "@/components/pages/page-section";
import { NAV_SECTIONS, PUBLIC_NAV_SECTIONS } from "@/lib/nav-sections";

/**
 * Landing page for a navigation section that has no hand-built index: the
 * section's blurb, then the public menu groups. Unfinished pages are not
 * listed.
 */
export function SectionIndex({
  children,
  href,
}: {
  /** What is new or now in the section, before the links. */
  children?: ReactNode;
  href: string;
}) {
  const section = NAV_SECTIONS.find((entry) => entry.href === href);
  if (!section) {
    notFound();
  }
  const available = PUBLIC_NAV_SECTIONS.find((entry) => entry.href === href);
  return (
    <>
      <PageHeader description={section.blurb} title={section.label} />
      {children}
      {available?.groups.map((group) => (
        <PageSection heading={group.heading} key={group.heading}>
          <LinkList links={group.links} />
        </PageSection>
      ))}
    </>
  );
}
