import { MonthFigures } from "@/components/home/data-sections";
import { PageSection } from "@/components/pages/page-section";
import { SectionIndex } from "@/components/pages/section-index";
import { dataMonth } from "@/lib/month-summary";
import { NAV_SECTIONS } from "@/lib/nav-sections";

const HREF = "/climate";
const SECTION = NAV_SECTIONS.find((section) => section.href === HREF);

export const dynamic = "force-dynamic";
export const metadata = {
  title: SECTION?.label,
  description: SECTION?.blurb,
};

export default function Page() {
  return (
    <SectionIndex href={HREF}>
      <PageSection heading={dataMonth().label}>
        <MonthFigures />
      </PageSection>
    </SectionIndex>
  );
}
