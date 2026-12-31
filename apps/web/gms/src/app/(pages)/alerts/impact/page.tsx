import { PageHeader } from "@/components/page-header";
import { InfoTable } from "@/components/pages/info-table";
import { PageSection } from "@/components/pages/page-section";
import { Prose } from "@/components/pages/prose";

export const metadata = {
  title: "Impact-based warnings",
  description:
    "What a warning means for you, not just what the weather will do.",
};

export default function ImpactWarningsPage() {
  return (
    <>
      <PageHeader
        description="What a warning means for you, not just what the weather will do."
        title="Impact-based warnings"
      />
      <PageSection heading="Forecasting the consequence, not only the weather">
        <Prose
          paragraphs={[
            "A traditional forecast says what the atmosphere will do. An impact-based warning says what that will mean on the ground — which roads flood, which crossings close, which sea conditions stop a fishing trip.",
            "Every Grenada Meteorological Service warning is built around real hazard likelihood and impact, not meteorological thresholds alone.",
          ]}
        />
      </PageSection>
      <PageSection heading="From likelihood and impact to a colour">
        <Prose
          paragraphs={[
            "Forecasters weigh two questions: how likely is it, and how bad would it be? A likely hazard with small effects and an unlikely one with severe effects can both call for attention. The answer is a colour.",
          ]}
        />
        <div className="mt-4">
          <InfoTable
            caption="The four colours of alerts and warnings"
            headers={["Colour", "What it asks of you"]}
            rows={[
              ["Green", "No protective action needed now"],
              ["Yellow", "Be aware"],
              ["Orange", "Be prepared"],
              ["Red", "Take action now"],
            ]}
          />
        </div>
      </PageSection>
      <PageSection heading="Forecaster judgement">
        <Prose
          paragraphs={[
            "No table decides alone. A duty forecaster may raise or lower the colour where operational experience justifies it, and records the reason on the warning.",
            "Local knowledge matters here: a river crossing that has failed twice this season carries a higher impact than its rainfall total alone would suggest.",
          ]}
        />
      </PageSection>
    </>
  );
}
