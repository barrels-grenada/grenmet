import Link from "next/link";
import { PageHeader } from "@/components/page-header";
export const metadata = {
  title: "About the information on this website",
  description: "How to read our forecasts, observations and dated information.",
};
export default function InformationPage() {
  return (
    <>
      <PageHeader
        description="How to read our forecasts, observations and dated information."
        title="About the information on this website"
      />
      <article className="text-body-base text-gm-text-primary leading-body-base max-w-prose space-y-4">
        <p>
          Issued products identify their date, time, area and validity. Read
          those details before using or sharing a forecast. A later issue may
          update the assessment.
        </p>
        <h2 className="font-gm-heading text-gm-heading text-heading-sm leading-heading-sm pt-2 font-bold">
          Current and past information
        </h2>
        <p>
          Past reports carry their own date and are not live observations. When
          a connected product service is unavailable, the page says so.
        </p>
        <h2 className="font-gm-heading text-gm-heading text-heading-sm leading-heading-sm pt-2 font-bold">
          Forecasts and observations
        </h2>
        <p>
          A forecast describes expected conditions. An observation records
          conditions at a stated place and time. The site keeps these labels
          distinct, including when an older observation is the latest one
          available.
        </p>
        <h2 className="font-gm-heading text-gm-heading text-heading-sm leading-heading-sm pt-2 font-bold">
          Questions about a product
        </h2>
        <p>
          Contact GMS with the product name and issue time if the wording or
          validity is unclear.
        </p>
        <Link className="text-gm-blue-ink underline" href="/about/contact">
          Contact GMS
        </Link>
      </article>
    </>
  );
}
