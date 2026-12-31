import Link from "next/link";
import { PageHeader } from "@/components/page-header";
export const metadata = {
  title: "Accessibility",
  description:
    "How to use this site with a keyboard or screen reader, and how to report a barrier.",
};
export default function AccessibilityPage() {
  return (
    <>
      <PageHeader
        description="How to use this site with a keyboard or screen reader, and how to report a barrier."
        title="Accessibility"
      />
      <article className="text-body-base text-gm-text-primary leading-body-base max-w-prose space-y-4">
        <p>
          Our aim is to make weather information understandable and usable
          across devices. Product pages present the issue time, validity and
          content as text.
        </p>
        <h2 className="font-gm-heading text-gm-heading text-heading-sm leading-heading-sm pt-2 font-bold">
          Using the site
        </h2>
        <p>
          Use Tab to move through links and controls, and Enter to activate a
          link. Expandable updates can be opened from their summary. Alert
          severity is stated in words as well as colour.
        </p>
        <h2 className="font-gm-heading text-gm-heading text-heading-sm leading-heading-sm pt-2 font-bold">
          Report a barrier
        </h2>
        <p>
          If a page or control prevents you from getting the information you
          need, tell us the page address, device or browser, and what happened.
          Include the product name and date when relevant.
        </p>
        <Link className="text-gm-blue-ink underline" href="/about/contact">
          Report an accessibility issue to GMS
        </Link>
        <p>
          <Link className="text-gm-blue-ink underline" href="/sitemap">
            Browse the text sitemap
          </Link>
        </p>
      </article>
    </>
  );
}
