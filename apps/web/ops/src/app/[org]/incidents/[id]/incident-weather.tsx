import type { IncidentDetail } from "@barrelsgd/api-client";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { GRENADA_AIRPORTS } from "@/lib/form-choices";
import { airportName, when } from "@/lib/report-format";
import { IncidentSubmit } from "./incident-forms";

const FIELD = "bg-background block min-h-11 w-full rounded-md border px-2";
const MINUTE_MS = 60_000;

/** How far the observation is from the incident, so an old one never passes for its weather. */
function distance(observedAt: string, occurredAt: string): string {
  const minutes = Math.round(
    (Date.parse(observedAt) - Date.parse(occurredAt)) / MINUTE_MS
  );
  if (minutes === 0) return "at the time of the incident";
  const size = Math.abs(minutes);
  const hours = Math.floor(size / 60);
  const words = [
    hours ? `${hours} h` : "",
    size % 60 ? `${size % 60} min` : "",
  ];
  const side = minutes < 0 ? "before" : "after";
  return `${words.filter(Boolean).join(" ")} ${side} the incident`;
}

function Report({ incident }: { incident: IncidentDetail }) {
  const { occurred_at: occurredAt, weather } = incident;
  if (!weather) {
    return (
      <p className="text-muted-foreground text-sm">
        No weather report on this incident yet.
      </p>
    );
  }
  return (
    <>
      <p className="font-mono text-sm">{weather.report}</p>
      <p className="text-muted-foreground text-sm">
        {airportName(weather.station)}.{" "}
        {weather.observed_at
          ? `Observed ${when(weather.observed_at)} Grenada time, ${distance(weather.observed_at, occurredAt)}. `
          : "The time of the observation is not known. "}
        {weather.source === "manual"
          ? "Typed in by a person."
          : "From the Met Service observations."}
      </p>
    </>
  );
}

function StationField({ station }: { station: string }) {
  const codes = [
    ...new Set([...GRENADA_AIRPORTS, ...(station ? [station] : [])]),
  ];
  return (
    <label className="block text-sm">
      Airport of the report
      <select className={FIELD} defaultValue={station} name="station" required>
        <option value="">Choose an airport</option>
        {codes.map((code) => (
          <option key={code} value={code}>
            {airportName(code)}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * The METAR or SPECI nearest the incident's time. A person presses the button:
 * it writes to the record. Without an observation the report can be typed in.
 */
export function IncidentWeather({
  action,
  incident,
}: {
  /** Where the forms post; absent while the incident takes no changes. */
  action?: string;
  incident: IncidentDetail;
}) {
  const station = incident.weather?.station ?? incident.airport ?? "";
  return (
    <section
      aria-labelledby="weather-title"
      className="bg-card min-w-0 space-y-3 rounded-md border p-4 wrap-anywhere"
    >
      <h2 className="font-semibold" id="weather-title">
        Weather at the time
      </h2>
      <Report incident={incident} />
      {action ? (
        <>
          <form
            action={action}
            className="flex flex-wrap items-end gap-3"
            method="post"
          >
            <input name="how" type="hidden" value="find" />
            <StationField station={station} />
            <IncidentSubmit outline>
              {incident.weather
                ? "Find it again and replace"
                : "Find the weather report"}
            </IncidentSubmit>
          </form>
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center text-sm underline underline-offset-2">
              Type the report in
            </summary>
            <form action={action} className="space-y-3" method="post">
              <input name="how" type="hidden" value="type" />
              <p className="text-muted-foreground text-sm">
                Only when it can&apos;t be found. It is marked as typed in
                {incident.weather ? ", and replaces the one above" : ""}.
              </p>
              <StationField station={station} />
              <label className="block text-sm">
                Observed at (Grenada time)
                <input
                  className={FIELD}
                  name="observed_at"
                  required
                  type="datetime-local"
                />
              </label>
              <label className="block text-sm">
                METAR or SPECI
                <Textarea
                  className="bg-background rounded-md font-mono"
                  maxLength={1000}
                  name="report"
                  required
                  rows={2}
                />
              </label>
              <IncidentSubmit outline>Save the typed report</IncidentSubmit>
            </form>
          </details>
        </>
      ) : null}
    </section>
  );
}
