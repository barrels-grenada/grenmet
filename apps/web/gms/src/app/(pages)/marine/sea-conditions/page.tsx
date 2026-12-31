import { Measure } from "@/components/measure";
import { ModelMap } from "@/components/model-map";
import { PageHeader } from "@/components/page-header";
import { InfoTable } from "@/components/pages/info-table";
import { PageSection } from "@/components/pages/page-section";
import { UnavailableNotice } from "@/components/pages/unavailable-notice";
import { feedToCome, fetchSatelliteLatest, modelMap } from "@/lib/satellite";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Sea conditions",
  description: "Sea state around Grenada, Carriacou and Petite Martinique.",
};

/**
 * Wave heights in metres, shown in the visitor's unit system. Two decimals
 * keep the band edges exact (1.25 m is not 1.3 m).
 */
const HEIGHT = { places: 2, quantity: "height" } as const;

export default async function SeaConditionsPage() {
  const pictures = await fetchSatelliteLatest();
  const waves = modelMap(pictures.images, "waves");
  const toCome = feedToCome(pictures, "waves");
  return (
    <>
      <PageHeader
        description="Sea state around the tri-island state."
        title="Sea conditions"
      />
      {waves ? (
        <PageSection heading="Wave heights around us">
          <ModelMap image={waves} kind="waves" />
        </PageSection>
      ) : (
        <PageSection>
          {toCome ? (
            <p
              className="ui-card text-body-base leading-body-base p-4"
              role="status"
            >
              {toCome}
            </p>
          ) : (
            <UnavailableNotice product="The wave map" />
          )}
        </PageSection>
      )}
      <PageSection heading="Sea state scale">
        <InfoTable
          headers={[
            "Description",
            "Wave height",
            "What it means for small craft",
          ]}
          rows={[
            [
              "Smooth",
              <Measure
                key="smooth"
                measure={{ ...HEIGHT, low: 0.5, prefix: "Under " }}
              />,
              "Comfortable for all vessels",
            ],
            [
              "Slight",
              <Measure
                key="slight"
                measure={{ ...HEIGHT, low: 0.5, high: 1.25 }}
              />,
              "Routine operating conditions",
            ],
            [
              "Moderate",
              <Measure
                key="moderate"
                measure={{ ...HEIGHT, low: 1.25, high: 2.5 }}
              />,
              "Uncomfortable in small open boats",
            ],
            [
              "Rough",
              <Measure
                key="rough"
                measure={{ ...HEIGHT, low: 2.5, high: 4 }}
              />,
              "Hazardous for small craft",
            ],
            [
              "Very rough",
              <Measure
                key="very-rough"
                measure={{ ...HEIGHT, low: 4, prefix: "Over " }}
              />,
              "Small craft should remain in port",
            ],
          ]}
        />
      </PageSection>
    </>
  );
}
