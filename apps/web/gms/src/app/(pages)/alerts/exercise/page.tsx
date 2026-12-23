import { PageHeader } from "@/components/page-header";
import { InfoTable } from "@/components/pages/info-table";
import { PageSection } from "@/components/pages/page-section";
import { Prose } from "@/components/pages/prose";

export const metadata = {
  title: "Exercises and drills",
  description:
    "How practice messages of the Grenada Meteorological Service are labelled on this site.",
};

export default function ExercisePage() {
  return (
    <>
      <PageHeader
        description="How practice messages are labelled."
        title="Exercises and drills"
      />
      <PageSection heading="How to tell a practice message">
        <Prose
          paragraphs={[
            "A practice message has the status Exercise or Test. While only practice messages are running, the alerts page shows the banner “Exercise — this is a drill”.",
            "When a real warning is in effect too, the practice message is listed with the label “Exercise: not a live warning” or “Test: not a live warning”.",
            "The headline and the text of a practice message can read like those of a real warning, so look for the banner or the label. If in doubt, treat it as real.",
            "Our RSS and GeoJSON feeds carry real warnings only. Practice messages are left out of them.",
          ]}
        />
      </PageSection>
      <PageSection heading="Regular exercises">
        <InfoTable
          headers={["Exercise", "Hazard", "Typically held"]}
          rows={[
            ["CARIBE WAVE", "Tsunami", "March, region-wide"],
            [
              "National hurricane simulation",
              "Tropical cyclone",
              "Before 1 June",
            ],
            [
              "Internal warning drills",
              "Various",
              "Through the year, unannounced",
            ],
          ]}
        />
      </PageSection>
      <PageSection heading="Why we run them">
        <Prose
          paragraphs={[
            "A warning system is only as good as the last time it was tested end to end — from the forecaster issuing the message, through dissemination, to whether it reached people and whether they knew what to do.",
            "Exercises find the failures that matter while nothing is at stake: a broken distribution list, a channel nobody monitors, a message that was technically correct and practically unclear.",
          ]}
        />
      </PageSection>
    </>
  );
}
