import { relativeTime } from "./home-data";
import { loadLatestMetar } from "./home-loaders";
import { pickLatestMetar, TGPY_STATION_ID } from "./latest-metar";
import { AERODROME, zuluClock } from "./next-issues";
import { Panel, PanelEmpty, PanelUnavailable } from "./panel";

function Figure({ label, value }: { label: string; value: string | null }) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="font-semibold tabular-nums">{value ?? "—"}</dd>
    </div>
  );
}

export async function MetarPanel({ className }: { className?: string }) {
  const result = await loadLatestMetar();
  const title = `Latest at ${AERODROME} (${TGPY_STATION_ID})`;

  if (!result.ok) {
    return (
      <Panel className={className} title={title}>
        <PanelUnavailable message={result.message} />
      </Panel>
    );
  }

  const metar = pickLatestMetar(result.data, AERODROME);
  if (!metar) {
    return (
      <Panel className={className} title={title}>
        <PanelEmpty>
          No accepted METAR in the latest register entries.
        </PanelEmpty>
      </Panel>
    );
  }

  return (
    <Panel
      className={className}
      description={`${zuluClock(new Date(metar.observedAt))} METAR · ${relativeTime(metar.observedAt)}`}
      title={title}
    >
      <p className="bg-muted rounded-md p-3 font-mono text-xs leading-relaxed break-words">
        {metar.raw}
      </p>
      <dl className="mt-3 grid grid-cols-3 gap-3 text-center">
        <Figure label="Wind" value={metar.wind} />
        <Figure label="Temp" value={metar.temperature} />
        <Figure label="QNH" value={metar.qnh} />
      </dl>
    </Panel>
  );
}
