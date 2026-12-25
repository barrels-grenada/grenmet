import { PageHeader } from "@/components/page-header";
import { InfoTable } from "@/components/pages/info-table";
import { PageSection } from "@/components/pages/page-section";
import { GLOSSARY } from "@/lib/glossary";

export const metadata = {
  title: "Weather glossary",
  description:
    "The terms used in Grenada Meteorological Service forecasts and warnings, explained.",
};

export default function GlossaryPage() {
  return (
    <>
      <PageHeader
        description="The terms we use in forecasts and warnings."
        title="Weather glossary"
      />
      {GLOSSARY.map(({ heading, terms }) => (
        <PageSection heading={heading} key={heading}>
          <InfoTable headers={["Term", "Meaning"]} rows={terms} />
        </PageSection>
      ))}
    </>
  );
}
