import type {
  EarthquakeEvent,
  EarthquakesResponse,
  NaturalEventItem,
  NaturalEventsResponse,
  SpaceWeatherResponse,
  SpaceWeatherScaleLevel,
} from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { InfoTable } from "@/components/pages/info-table";
import { stampLabel } from "@/lib/clock";
import {
  fetchEarthquakes,
  fetchNaturalEvents,
  fetchSpaceWeather,
} from "@/lib/hazard-feeds";

const NOT_REPORTED = "Not reported";
const NOT_OFFICIAL =
  "This is not a GMS product and not a GMS warning. It is shown for information only and never replaces an official alert or warning from GMS or the National Disaster Management Agency.";
const HEADING_CLASS =
  "font-gm-heading text-gm-heading text-heading-sm leading-heading-sm font-bold";
const NOTE_CLASS =
  "rounded-gm-card border-gm-border text-body leading-body text-gm-text-secondary border p-4";
const STALE_CLASS =
  "rounded-gm-card border-gm-border bg-gm-surface text-body-sm leading-body-sm border p-3";
const LINK_CLASS =
  "text-gm-blue-ink font-semibold underline underline-offset-2";

function Section({
  children,
  id,
  title,
}: {
  children: ReactNode;
  id: string;
  title: string;
}) {
  return (
    <section aria-labelledby={id} className="mb-8 space-y-3 lg:mb-12">
      <h2 className={HEADING_CLASS} id={id}>
        {title}
      </h2>
      {children}
    </section>
  );
}

/** Words for a feed that is off, unreachable or has never fetched. Never an error page. */
function Unavailable({ what }: { what: string }) {
  return (
    <p className={NOTE_CLASS} role="status">
      {what} are not available right now. Nothing is shown here until the feed
      is back. Check back later, and rely on GMS alerts and warnings for
      official information.
    </p>
  );
}

function StaleNotice({
  fetchedAt,
  hours,
}: {
  fetchedAt?: string | null;
  hours: string;
}) {
  return (
    <p className={STALE_CLASS} role="status">
      This list is older than usual (more than {hours}).
      {fetchedAt ? ` Last updated ${stampLabel(fetchedAt)}.` : ""} A newer
      update is expected.
    </p>
  );
}

function Credit({
  attribution,
  fetchedAt,
}: {
  attribution: string;
  fetchedAt?: string | null;
}) {
  return (
    <>
      <p className="text-body-sm leading-body-sm text-gm-text-secondary">
        <span className="font-semibold">Source:</span> {attribution}
        {" · "}
        <span className="font-semibold">Status:</span> External source · Not a
        GMS product
        {fetchedAt && ` · Last updated ${stampLabel(fetchedAt)}`}
      </p>
      <p className="text-body-sm leading-body-sm text-gm-text-secondary">
        {NOT_OFFICIAL}
      </p>
    </>
  );
}

function ExternalLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      className={LINK_CLASS}
      href={href}
      rel="noopener noreferrer"
      target="_blank"
    >
      {label}
    </a>
  );
}

function whole(value: number): string {
  return String(Math.round(value));
}

/** Table rows, newest first. A missing depth reads "Not reported", never zero. */
export function earthquakeRows(events: readonly EarthquakeEvent[]) {
  return [...events]
    .sort((a, b) => b.time.localeCompare(a.time))
    .map((quake) => [
      stampLabel(quake.time),
      `M ${quake.magnitude.toFixed(1)}`,
      quake.place?.trim() || NOT_REPORTED,
      typeof quake.depth_km === "number"
        ? `${quake.depth_km.toFixed(0)} km`
        : NOT_REPORTED,
      `${whole(quake.distance_km)} km`,
      quake.url ? (
        <ExternalLink
          href={quake.url}
          key={quake.id}
          label="USGS event page (opens in a new tab)"
        />
      ) : (
        NOT_REPORTED
      ),
    ]);
}

function EarthquakeBody({ data }: { data: EarthquakesResponse }) {
  const events = data.events ?? [];
  const fetchedAt = data.provenance?.fetched_at;
  return (
    <>
      <p className="text-body leading-body text-gm-text-secondary">
        Earthquakes of magnitude {data.min_magnitude} and above within{" "}
        {whole(data.radius_km)} km of Grenada in the last 30 days, newest first.
        Times are Grenada time (AST). A tsunami flag from USGS is not a tsunami
        warning.
      </p>
      {data.stale && <StaleNotice fetchedAt={fetchedAt} hours="3 hours" />}
      {events.length === 0 ? (
        <p className={NOTE_CLASS} role="status">
          No earthquake of magnitude {data.min_magnitude} or above has been
          reported within {whole(data.radius_km)} km of Grenada in the last 30
          days.
        </p>
      ) : (
        <InfoTable
          caption="Earthquakes near Grenada from the US Geological Survey, newest first"
          headers={[
            "Time (Grenada)",
            "Magnitude",
            "Place",
            "Depth",
            "Distance from Grenada",
            "Details",
          ]}
          monoColumns={[1, 3, 4]}
          rows={earthquakeRows(events)}
        />
      )}
      <Credit attribution={data.attribution} fetchedAt={fetchedAt} />
    </>
  );
}

/** Caribbean earthquakes from USGS (#2430). */
export async function EarthquakeList() {
  const result = await fetchEarthquakes();
  return (
    <Section id="earthquakes-heading" title="Earthquakes near Grenada">
      {result.status === "ok" ? (
        <EarthquakeBody data={result.data} />
      ) : (
        <Unavailable what="Earthquake reports from the US Geological Survey" />
      )}
    </Section>
  );
}

/** Table rows, newest first. Open events say so; closed ones show when they closed. */
export function naturalEventRows(events: readonly NaturalEventItem[]) {
  return [...events]
    .sort((a, b) => b.time.localeCompare(a.time))
    .map((event) => [
      event.title,
      event.category_title,
      stampLabel(event.time),
      `${whole(event.distance_km)} km`,
      event.closed_at ? `Closed ${stampLabel(event.closed_at)}` : "Open",
      event.url ? (
        <ExternalLink
          href={event.url}
          key={event.id}
          label="NASA EONET event page (opens in a new tab)"
        />
      ) : (
        NOT_REPORTED
      ),
    ]);
}

function NaturalEventBody({ data }: { data: NaturalEventsResponse }) {
  const events = data.events ?? [];
  const fetchedAt = data.provenance?.fetched_at;
  return (
    <>
      <p className="text-body leading-body text-gm-text-secondary">
        Volcanoes, wildfires, storms and other events NASA tracks within{" "}
        {whole(data.radius_km)} km of Grenada, newest report first. Times are
        Grenada time (AST).
      </p>
      {data.stale && <StaleNotice fetchedAt={fetchedAt} hours="8 hours" />}
      {events.length === 0 ? (
        <p className={NOTE_CLASS} role="status">
          NASA lists no natural event within {whole(data.radius_km)} km of
          Grenada at the moment.
        </p>
      ) : (
        <InfoTable
          caption="Natural events near Grenada from NASA EONET, newest report first"
          headers={[
            "Event",
            "Kind",
            "Latest report (Grenada)",
            "Distance from Grenada",
            "Status",
            "Details",
          ]}
          monoColumns={[3]}
          rows={naturalEventRows(events)}
        />
      )}
      <Credit attribution={data.attribution} fetchedAt={fetchedAt} />
    </>
  );
}

/** Natural events from NASA EONET (#2430). */
export async function NaturalEventList() {
  const result = await fetchNaturalEvents();
  return (
    <Section id="natural-events-heading" title="Natural events near Grenada">
      {result.status === "ok" ? (
        <NaturalEventBody data={result.data} />
      ) : (
        <Unavailable what="Natural event reports from NASA" />
      )}
    </Section>
  );
}

const SCALES: readonly {
  key: "geomagnetic" | "solar_radiation" | "radio_blackout";
  label: string;
  letter: string;
  note: string;
}[] = [
  {
    key: "geomagnetic",
    label: "Geomagnetic storms",
    letter: "G",
    note: "Can disturb satellite navigation (GNSS).",
  },
  {
    key: "solar_radiation",
    label: "Solar radiation storms",
    letter: "S",
    note: "Can affect high-altitude flights and satellites.",
  },
  {
    key: "radio_blackout",
    label: "Radio blackouts",
    letter: "R",
    note: "Can cut high-frequency (HF) radio on the sunlit side of Earth.",
  },
];

/** "G1 · Minor" or "Not reported": the level is always words and a number, never colour. */
export function scaleLabel(
  letter: string,
  level: SpaceWeatherScaleLevel | null | undefined
): string {
  if (!level || typeof level.scale !== "number") return NOT_REPORTED;
  const words = level.text?.trim() || (level.scale === 0 ? "None" : "");
  return words
    ? `${letter}${level.scale} · ${words}`
    : `${letter}${level.scale}`;
}

function SpaceWeatherBody({ data }: { data: SpaceWeatherResponse }) {
  const alerts = data.alerts ?? [];
  const fetchedAt = data.provenance?.fetched_at;
  return (
    <>
      <p className="text-body leading-body text-gm-text-secondary">
        Current space weather levels from the NOAA Space Weather Prediction
        Center, on a scale from 0 (none) to 5 (extreme). These matter for HF
        radio and satellite navigation at the airport.
      </p>
      {data.stale && <StaleNotice fetchedAt={fetchedAt} hours="1 hour" />}
      <InfoTable
        caption="Current NOAA space weather scales"
        headers={["Scale", "Level now", "What it can affect"]}
        monoColumns={[1]}
        rows={SCALES.map((scale) => [
          scale.label,
          scaleLabel(scale.letter, data[scale.key]),
          scale.note,
        ])}
      />
      <h3 className="font-gm-heading text-gm-heading text-body leading-body font-bold">
        Alerts in the last 48 hours
      </h3>
      {alerts.length === 0 ? (
        <p className={NOTE_CLASS} role="status">
          NOAA has issued no space weather alert in the last 48 hours.
        </p>
      ) : (
        <ul className="space-y-3">
          {alerts.map((alert) => (
            <li
              className="rounded-gm-card border-gm-border border p-3"
              key={alert.id}
            >
              <details>
                <summary className="text-body leading-body cursor-pointer font-semibold">
                  {alert.headline?.trim() || alert.product_id} · issued{" "}
                  {stampLabel(alert.issued_at)}
                </summary>
                <p className="text-body-sm leading-body-sm text-gm-text-secondary mt-2 whitespace-pre-line">
                  {alert.message}
                </p>
              </details>
            </li>
          ))}
        </ul>
      )}
      <Credit attribution={data.attribution} fetchedAt={fetchedAt} />
      <p className="text-body-sm leading-body-sm text-gm-text-secondary">
        <ExternalLink
          href={data.source_url}
          label="NOAA Space Weather Prediction Center (opens in a new tab)"
        />
      </p>
    </>
  );
}

/** Space weather from NOAA SWPC (#2430). */
export async function SpaceWeatherPanel() {
  const result = await fetchSpaceWeather();
  return (
    <Section id="space-weather-heading" title="Space weather">
      {result.status === "ok" ? (
        <SpaceWeatherBody data={result.data} />
      ) : (
        <Unavailable what="Space weather reports from NOAA" />
      )}
    </Section>
  );
}
