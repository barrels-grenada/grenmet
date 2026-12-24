import type { VehiclePublic } from "@barrelsgd/api-client";
import { FIELD } from "@/components/controls";
import { SHOWN_FIELD } from "@/lib/fleet/inputs";
import { DATE_WORDS, KIND_WORDS } from "@/lib/fleet/words";

const PLACES = "vehicle-places";
const DATES = ["licence_until", "insurance_until", "service_due_on"] as const;

type Editable =
  | "asset_code"
  | "home_place"
  | "name"
  | "registration"
  | (typeof DATES)[number];

/** Number and kind, which stay as they are once the vehicle is added. */
export function FixedFields() {
  return (
    <>
      <label className="block">
        Number
        <input className={FIELD} maxLength={40} name="number" required />
        <span className="text-muted-foreground">
          As it stands on the vehicle. It cannot be changed later.
        </span>
      </label>
      <label className="block">
        Kind
        <select className={FIELD} defaultValue="" name="kind" required>
          <option value="">Choose…</option>
          {Object.entries(KIND_WORDS).map(([value, words]) => (
            <option key={value} value={value}>
              {words}
            </option>
          ))}
        </select>
        <span className="text-muted-foreground">
          It decides the points of the daily check, and cannot be changed later.
        </span>
      </label>
    </>
  );
}

/** What can be changed. Each field also sends what the page showed. */
export function VehicleFields({
  places,
  vehicle,
}: Readonly<{ places: string[]; vehicle: VehiclePublic | null }>) {
  const field = (name: Editable) => ({
    className: FIELD,
    defaultValue: vehicle?.[name] ?? "",
    name,
  });
  const shown = (name: Editable) =>
    vehicle ? (
      <input
        name={`${SHOWN_FIELD}${name}`}
        type="hidden"
        value={vehicle[name] ?? ""}
      />
    ) : null;
  return (
    <>
      <label className="block">
        Name
        <input {...field("name")} maxLength={160} required />
        {shown("name")}
      </label>
      <label className="block">
        Where it belongs
        <input
          {...field("home_place")}
          list={PLACES}
          maxLength={160}
          required
        />
        {shown("home_place")}
      </label>
      <datalist id={PLACES}>
        {places.map((place) => (
          <option key={place} value={place} />
        ))}
      </datalist>
      <label className="block">
        Registration (optional)
        <input {...field("registration")} maxLength={80} />
        {shown("registration")}
      </label>
      <label className="block">
        Asset code (optional)
        <input {...field("asset_code")} maxLength={100} />
        {shown("asset_code")}
      </label>
      {DATES.map((date) => (
        <label className="block" key={date}>
          {DATE_WORDS[date]} (optional)
          <input {...field(date)} type="date" />
          {shown(date)}
        </label>
      ))}
      <p className="text-muted-foreground">
        After the licence or the insurance ends, the list says that the vehicle
        must not be driven. Managers get a reminder 30 and 7 days before each
        date.
      </p>
    </>
  );
}
