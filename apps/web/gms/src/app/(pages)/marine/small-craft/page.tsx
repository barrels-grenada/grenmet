import { WhileKnown } from "@/components/in-force";
import { ReadOften } from "@/components/keep-current";
import { PageHeader } from "@/components/page-header";
import { NO_SMALL_CRAFT_WARNING } from "@/components/pages/alert-groups";
import { Checklist } from "@/components/pages/checklist";
import { ExerciseBanner } from "@/components/pages/exercise-banner";
import { LiveAlertGroups } from "@/components/pages/live-alert-groups";
import { PageSection } from "@/components/pages/page-section";
import { Prose } from "@/components/pages/prose";
import { PublishedProducts } from "@/components/pages/published-products";
import { fetchActiveAlerts } from "@/lib/cap";
import { fetchEventIcons } from "@/lib/event-icons";

export const metadata = {
  title: "Small craft alerts and warnings",
  description:
    "Marine alerts and warnings for small vessels in Grenada waters, and what they ask of you.",
};

export default async function SmallCraftPage() {
  // Start the icon read alongside the alerts (request-cached) so it adds no wait.
  void fetchEventIcons();
  const alerts = await fetchActiveAlerts();

  return (
    <>
      <ReadOften />
      <PageHeader
        description="Marine alerts and warnings for small vessels in Grenada waters."
        title="Small craft alerts and warnings"
      />
      <ExerciseBanner only={["Marine / Small Craft"]} result={alerts} />
      <PageSection heading="Warnings in effect now">
        <LiveAlertGroups
          emptyLabel={NO_SMALL_CRAFT_WARNING}
          only={["Marine / Small Craft"]}
          result={alerts}
        />
      </PageSection>
      <PageSection heading="GMS alerts (green level)">
        <PublishedProducts
          emptyNotice={
            <WhileKnown>No green marine alert is in effect.</WhileKnown>
          }
          kinds={["marine"]}
        />
      </PageSection>
      <PageSection heading="What counts as a small craft">
        <Prose
          paragraphs={[
            "There is no single length that defines a small craft. It depends on the vessel, its freeboard, its engine and the experience of whoever is aboard. An open fishing pirogue and a well-found 40-foot yacht face very different conditions in the same 2-metre sea.",
            "An alert or warning tells you the conditions. Judging whether your vessel and crew can handle them is yours to make.",
          ]}
        />
      </PageSection>
      <PageSection heading="When a marine alert or warning is in effect">
        <Checklist
          items={[
            "Consider postponing the trip, particularly a crossing to Carriacou or Petite Martinique.",
            "If you go, file a float plan with someone ashore — where you are heading and when you expect to return.",
            "Carry working communications, lifejackets for everyone aboard, and enough fuel to return against the wind.",
            "Expect conditions on the windward side and in the passage to be worse than the leeward coast where you departed.",
          ]}
        />
      </PageSection>
    </>
  );
}
