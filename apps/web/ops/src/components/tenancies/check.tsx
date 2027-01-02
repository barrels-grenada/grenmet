import type {
  TenancyHandoverLinePublic,
  TenancyHandoverPublic,
} from "@barrelsgd/api-client";
import { BUTTON, FIELD } from "@/components/controls";
import { CARD } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { Text } from "@/components/tenancies/fields";
import { when } from "@/lib/report-format";
import { CHECK_WORDS } from "@/lib/tenancies/words";

const CONDITIONS = ["Good", "Worn", "Dirty", "Damaged", "Missing"];

const said = (condition?: string | null, note?: string | null) =>
  [condition, note].filter(Boolean).join(". ");

/** What stood at the move-in, beside the field and never in it. */
function Before({ line }: Readonly<{ line: TenancyHandoverLinePublic }>) {
  return line.previous_condition ? (
    <p className="text-muted-foreground break-words">
      At the move-in: {said(line.previous_condition, line.previous_note)}
    </p>
  ) : null;
}

/** The conditions, one item under the other. All of them are saved together. */
export function CheckForm({
  api,
  check,
}: Readonly<{ api: string; check: TenancyHandoverPublic }>) {
  return (
    <KeptForm action={`${api}/check-save`} className="max-w-xl" comesBack>
      <input name="check_id" type="hidden" value={check.id} />
      <input name="revision" type="hidden" value={check.revision} />
      <datalist id="conditions">
        {CONDITIONS.map((condition) => (
          <option key={condition} value={condition} />
        ))}
      </datalist>
      {check.lines.map((line, index) => (
        <fieldset className={CARD} key={`${line.area}: ${line.item}`}>
          <legend className="max-w-full font-semibold">
            {line.area}: {line.item}
          </legend>
          <input name={`area.${index}`} type="hidden" value={line.area} />
          <input name={`item.${index}`} type="hidden" value={line.item} />
          <Before line={line} />
          <label className="block">
            Condition
            <input
              autoComplete="off"
              className={FIELD}
              defaultValue={line.condition ?? ""}
              list="conditions"
              maxLength={120}
              name={`condition.${index}`}
              required
            />
          </label>
          <label className="block">
            Note (optional)
            <input
              autoComplete="off"
              className={FIELD}
              defaultValue={line.note ?? ""}
              maxLength={500}
              name={`note.${index}`}
            />
          </label>
        </fieldset>
      ))}
      <button className={BUTTON} type="submit">
        Save the conditions
      </button>
    </KeptForm>
  );
}

/** The conditions to read. */
export function CheckLines({
  check,
}: Readonly<{ check: TenancyHandoverPublic }>) {
  return (
    <ul className="divide-y">
      {check.lines.map((line) => (
        <li className="space-y-1 py-3" key={`${line.area}: ${line.item}`}>
          <p className="break-words">
            <span className="font-semibold">
              {line.area}: {line.item}
            </span>
            <br />
            {said(line.condition, line.note) || "Not recorded yet"}
          </p>
          {line.changed ? <p>Changed since the move-in.</p> : null}
          <Before line={line} />
        </li>
      ))}
    </ul>
  );
}

/** Two names and one press. The person who recorded the conditions cannot do it. */
export function Confirm({
  api,
  check,
  name,
  people,
}: Readonly<{
  api: string;
  check: TenancyHandoverPublic;
  /** The name on the account of who is signed in. */
  name: string | null;
  people: string[];
}>) {
  return (
    <KeptForm action={`${api}/check-confirm`} className={`${CARD} max-w-xl`}>
      <h3 className="font-semibold">
        Confirm the {CHECK_WORDS[check.kind].toLowerCase()}
      </h3>
      <p>
        Read the conditions above together. After this nothing in the check can
        change.
      </p>
      <input name="check_id" type="hidden" value={check.id} />
      <input name="revision" type="hidden" value={check.revision} />
      <Text
        hint={name ? "From your account." : "Your account shows no name."}
        label="Officer"
        most={120}
        name="officer"
        noDraft
        value={name ?? ""}
      />
      <Text
        hint="The person who is there for the company."
        label="For the company"
        most={120}
        name="representative"
        noDraft
        options={people}
      />
      <button className={BUTTON} type="submit">
        Confirm the check
      </button>
    </KeptForm>
  );
}

/** Who recorded and who confirmed, with the names both sides gave. */
export function CheckFacts({
  check,
  open,
}: Readonly<{
  check: TenancyHandoverPublic;
  /** Whether the check can still be recorded and confirmed. */
  open: boolean;
}>) {
  if (check.confirmed_at) {
    return (
      <p className="break-words">
        Confirmed {when(check.confirmed_at)} by{" "}
        {check.confirmed_by_name ?? "a former account"}. Officer:{" "}
        {check.officer}. For the company: {check.representative}.
      </p>
    );
  }
  const recorded =
    check.revision === 0
      ? "No conditions are recorded yet."
      : `Recorded by ${check.recorded_by_name ?? "a former account"}.`;
  if (!open) {
    return (
      <p>
        {recorded} The tenancy ended, so this check stays without a
        confirmation.
      </p>
    );
  }
  return (
    <p>
      {recorded}
      {check.revision > 0
        ? " It waits for another colleague to confirm it."
        : ""}
    </p>
  );
}
