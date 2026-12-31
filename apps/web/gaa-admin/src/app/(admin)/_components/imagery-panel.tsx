import type { WeatherImage } from "@barrelsgd/api-client";
import type { ImagerySummary } from "./home-data";
import { relativeTime, summarizeImagery } from "./home-data";
import { loadImagery } from "./home-loaders";
import { ImageryStrip } from "./imagery-strip";
import { Panel, PanelEmpty, PanelUnavailable } from "./panel";

const MAX_FRAMES = 8;
const WHAT_IT_SHOWS = "Latest satellite and model frames";

function coverage(summary: ImagerySummary): string {
  if (summary.expected === 0) return WHAT_IT_SHOWS;
  const slots = `${summary.captured} of ${summary.expected} synoptic slots captured`;
  return summary.latest
    ? `${slots}, latest ${relativeTime(summary.latest.observationTime)}`
    : slots;
}

/** Newest frame per source — the strip shows breadth (every source), not a
 *  single source's timeline; that is what /wxwatch is for. */
function latestPerSource(
  groups: Awaited<ReturnType<typeof loadImagery>> & { ok: true }
): WeatherImage[] {
  return groups.data
    .map((group) => {
      const images = Object.values(group.synopticImages).filter(
        (image): image is WeatherImage => image !== null
      );
      return images.at(-1) ?? null;
    })
    .filter((image): image is WeatherImage => image !== null)
    .slice(0, MAX_FRAMES);
}

export async function ImageryPanel({ className }: { className?: string }) {
  const imagery = await loadImagery();

  if (!imagery.ok) {
    return (
      <Panel
        className={className}
        description={WHAT_IT_SHOWS}
        title="WxWatch imagery"
      >
        <PanelUnavailable message={imagery.message} />
      </Panel>
    );
  }

  const summary = summarizeImagery(imagery.data);
  const frames = latestPerSource(imagery);

  return (
    <Panel
      action={{ href: "/wxwatch", label: "Open gallery" }}
      className={className}
      description={coverage(summary)}
      title="WxWatch imagery"
    >
      {frames.length === 0 ? (
        <PanelEmpty>No imagery collected yet today.</PanelEmpty>
      ) : (
        <ImageryStrip images={frames} />
      )}
    </Panel>
  );
}
