import { LatestStories } from "@/components/news";
import { PageSection } from "@/components/pages/page-section";
import { SectionIndex } from "@/components/pages/section-index";
import { NAV_SECTIONS } from "@/lib/nav-sections";

const HREF = "/explore";
const SECTION = NAV_SECTIONS.find((section) => section.href === HREF);

export const dynamic = "force-dynamic";
export const metadata = {
  title: SECTION?.label,
  description: SECTION?.blurb,
};

export default function Page() {
  return (
    <SectionIndex href={HREF}>
      <PageSection heading="Latest news">
        <LatestStories />
      </PageSection>
    </SectionIndex>
  );
}
