import { SectionIndex } from "@/components/pages/section-index";
import { NAV_SECTIONS } from "@/lib/nav-sections";

const HREF = "/services";
const SECTION = NAV_SECTIONS.find((section) => section.href === HREF);

export const metadata = {
  title: SECTION?.label,
  description: SECTION?.blurb,
};

export default function Page() {
  return <SectionIndex href={HREF} />;
}
