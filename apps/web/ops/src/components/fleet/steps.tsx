import { randomUUID } from "node:crypto";
import type { VehiclePublic } from "@barrelsgd/api-client";
import { BUTTON, FIELD, LINK } from "@/components/controls";
import { KeptForm } from "@/components/kept-form";
import { STOP_WORDS } from "@/lib/fleet/words";

const LONGEST = 2000;
const CARD = "bg-card mt-3 space-y-4 rounded-md border p-4";
const SUMMARY =
  "hover:bg-muted inline-flex min-h-12 cursor-pointer items-center rounded-md border px-4";

export function ReportFault({ api }: Readonly<{ api: string }>) {
  return (
    <details>
      <summary className={SUMMARY}>Report a fault</summary>
      <KeptForm
        action={`${api}/fault`}
        className={CARD}
        comesBack
        once={randomUUID()}
      >
        <label className="block">
          What is wrong
          <textarea
            className={FIELD}
            maxLength={LONGEST}
            name="note"
            required
            rows={3}
          />
          <span className="text-muted-foreground">
            Write about the vehicle, not about people.
          </span>
        </label>
        <fieldset className="space-y-3">
          <legend>Is it still safe to drive?</legend>
          {[
            { value: "yes", words: "Yes" },
            { value: "no", words: "No, block it at once" },
          ].map(({ value, words }) => (
            <label
              className="flex min-h-12 items-center gap-3 rounded-md border px-4"
              key={value}
            >
              <input
                className="size-5"
                name="safety"
                required
                type="radio"
                value={value}
              />
              {words}
            </label>
          ))}
        </fieldset>
        <button className={BUTTON} type="submit">
          Report the fault
        </button>
      </KeptForm>
    </details>
  );
}

export function Block({ api }: Readonly<{ api: string }>) {
  return (
    <details>
      <summary className={SUMMARY}>Block the vehicle</summary>
      <KeptForm
        action={`${api}/block`}
        className={CARD}
        comesBack
        once={randomUUID()}
      >
        <label className="block">
          Why nobody may drive it
          <textarea
            className={FIELD}
            maxLength={LONGEST}
            name="reason"
            required
            rows={2}
          />
        </label>
        <button className={BUTTON} type="submit">
          Block it
        </button>
      </KeptForm>
    </details>
  );
}

export function Retire({ api }: Readonly<{ api: string }>) {
  return (
    <details>
      <summary className={SUMMARY}>Retire the vehicle</summary>
      <KeptForm action={`${api}/retire`} className={CARD} comesBack>
        <p>
          A retired vehicle cannot come back, and its number stays taken. Its
          history can still be read.
        </p>
        <label className="block">
          Why it is retired
          <textarea
            className={FIELD}
            maxLength={LONGEST}
            name="reason"
            required
            rows={2}
          />
        </label>
        <button className={BUTTON} type="submit">
          Retire it for good
        </button>
      </KeptForm>
    </details>
  );
}

export function Repair({
  api,
  fault,
}: Readonly<{ api: string; fault: string }>) {
  return (
    <details>
      <summary className={SUMMARY}>Record the repair</summary>
      <KeptForm action={`${api}/repair`} className={CARD} comesBack>
        <input name="fault" type="hidden" value={fault} />
        <label className="block">
          What was repaired
          <textarea
            className={FIELD}
            maxLength={LONGEST}
            name="note"
            required
            rows={2}
          />
        </label>
        <p>
          You are recorded as the person who repaired it. Somebody else releases
          the vehicle.
        </p>
        <button className={BUTTON} type="submit">
          Save the repair
        </button>
      </KeptForm>
    </details>
  );
}

/** Vehicle, point and remark go along by themselves. */
export function AskForOrder({
  api,
  fault,
}: Readonly<{ api: string; fault: string }>) {
  return (
    <KeptForm action={`${api}/order`}>
      <input name="fault" type="hidden" value={fault} />
      <button className={LINK} type="submit">
        Ask for a work order
      </button>
    </KeptForm>
  );
}

/** A release names the block that was read here. What stops it is said beforehand. */
export function Release({
  api,
  vehicle,
}: Readonly<{ api: string; vehicle: VehiclePublic }>) {
  if (vehicle.release_stop) return <p>{STOP_WORDS[vehicle.release_stop]}</p>;
  return (
    <KeptForm
      action={`${api}/release`}
      className="space-y-3"
      once={randomUUID()}
    >
      <input name="block_id" type="hidden" value={vehicle.block_id ?? ""} />
      <p>
        Release it only when you have seen that it is safe. Whoever repaired it
        cannot release it.
      </p>
      <button className={LINK} type="submit">
        Release the vehicle
      </button>
    </KeptForm>
  );
}
