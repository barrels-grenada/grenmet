import type { AccessPassPublic, PassLevelInput } from "@barrelsgd/api-client";
import { TriangleAlert } from "lucide-react";
import { BUTTON, FIELD } from "@/components/controls";
import { CARD, Fold } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { grenadaToday } from "@/lib/log-day";
import { lastDay, MOST_MONTHS, nextDay } from "@/lib/passes/days";
import { longDay } from "@/lib/report-format";

type PassForm = Readonly<{ api: string; pass: AccessPassPublic }>;

function Reason({
  api,
  button,
  label,
  title,
  version,
}: Readonly<{
  api: string;
  button: string;
  label: string;
  title: string;
  /** For a decision: the version that was read. */
  version?: number;
}>) {
  return (
    <Fold title={title}>
      <KeptForm action={api} className={CARD} comesBack>
        {version ? (
          <input name="version" type="hidden" value={version} />
        ) : null}
        <label className="block">
          {label}
          <textarea
            className={FIELD}
            maxLength={500}
            name="reason"
            required
            rows={2}
          />
        </label>
        <button className={BUTTON} type="submit">
          {button}
        </button>
      </KeptForm>
    </Fold>
  );
}

function Approve({
  api,
  level,
  pass,
}: PassForm & Readonly<{ level: PassLevelInput | null }>) {
  if (pass.left) {
    return (
      <p>
        The applicant is no longer in this organisation, so this cannot be
        approved.
      </p>
    );
  }
  if (!level) {
    return (
      <p>
        "{pass.level}" is no longer in use, so this cannot be approved. Send it
        back so that another level can be chosen.
      </p>
    );
  }
  const today = grenadaToday();
  const longest = lastDay(today, level.max_months ?? MOST_MONTHS);
  return (
    <KeptForm action={`${api}/approve`} className={CARD} comesBack>
      <h2 className="text-lg font-semibold">Approve</h2>
      <input name="version" type="hidden" value={pass.version} />
      <label className="block">
        Last day of the pass
        <input
          className={FIELD}
          data-draft-start=""
          defaultValue={longest}
          max={longest}
          min={today}
          name="last_day"
          required
          type="date"
        />
        <span className="text-muted-foreground">
          From the level: at most {level.max_months ?? MOST_MONTHS} months.
          Choose an earlier day if the work ends sooner.
        </span>
      </label>
      <label className="flex min-h-12 items-center gap-3 rounded-md border px-4 py-2">
        <input
          className="size-5 shrink-0"
          name="allow_second"
          type="checkbox"
        />
        This person may have a second valid pass at the same time
      </label>
      <button className={BUTTON} type="submit">
        Approve it
      </button>
    </KeptForm>
  );
}

/** Why FastAPI would refuse to issue this approved pass now. */
function noCard(
  pass: AccessPassPublic,
  level: PassLevelInput | null
): string | null {
  const refuse =
    "Ask the security manager to refuse it, so that it can be sent again.";
  if (pass.left)
    return `The applicant is no longer in this organisation. ${refuse}`;
  if (!level) return `"${pass.level}" is no longer in use. ${refuse}`;
  return pass.valid_to && pass.valid_to < grenadaToday()
    ? `The approved last day has passed. ${refuse}`
    : null;
}

function Issue({
  api,
  level,
  pass,
  previous,
}: PassForm &
  Readonly<{
    level: PassLevelInput | null;
    previous: AccessPassPublic | null;
  }>) {
  const obstacle = noCard(pass, level);
  if (obstacle) return <p>{obstacle}</p>;
  const today = grenadaToday();
  const running =
    pass.action === "renewal" &&
    previous?.status === "issued" &&
    previous.valid_to !== null &&
    previous.valid_to >= today;
  const after = running && previous?.valid_to ? nextDay(previous.valid_to) : "";
  // A first day after the approved last day would be refused.
  const fits = after !== "" && pass.valid_to !== null && after <= pass.valid_to;
  return (
    <KeptForm action={`${api}/issue`} className={CARD} comesBack>
      <h2 className="text-lg font-semibold">Issue the card</h2>
      <label className="block">
        Number on the card
        <input
          autoComplete="off"
          className={FIELD}
          maxLength={40}
          name="number"
          required
        />
      </label>
      <label className="block">
        First day
        <input
          className={FIELD}
          data-draft-start=""
          defaultValue={fits ? after : today}
          max={pass.valid_to ?? undefined}
          name="valid_from"
          required
          type="date"
        />
        <span className="text-muted-foreground">
          {fits && previous?.valid_to
            ? `The day after the present pass ends, ${longDay(previous.valid_to)}.`
            : "Today."}
        </span>
      </label>
      <button className={BUTTON} type="submit">
        Issue the pass
      </button>
    </KeptForm>
  );
}

/** What to know before a decision. */
function Before({ pass }: Readonly<{ pass: AccessPassPublic }>) {
  return (
    <>
      {pass.revoked_before ? (
        <p className="flex items-start gap-1.5 font-semibold">
          <TriangleAlert
            aria-hidden="true"
            className="mt-0.5 size-5 shrink-0"
          />
          Another pass of this person was revoked. Read why before you decide.
        </p>
      ) : null}
      {pass.mine ? (
        <p>This is your own application. Another person decides on it.</p>
      ) : null}
    </>
  );
}

/** Nobody records the return of their own card. */
function TakeBack({
  api,
  pass,
}: Readonly<{ api: string; pass: AccessPassPublic }>) {
  if (pass.mine) return <p>Ask another desk officer to take back your card.</p>;
  return (
    <KeptForm action={`${api}/return-card`}>
      <button className={BUTTON} type="submit">
        {pass.status === "issued"
          ? "Take the card back and end the pass"
          : "Take the card back"}
      </button>
    </KeptForm>
  );
}

/** The steps this person may take from where the pass is now. */
export function PassSteps({
  api,
  can,
  level,
  pass,
  previous,
}: PassForm &
  Readonly<{
    can: ReadonlySet<string>;
    level: PassLevelInput | null;
    previous: AccessPassPublic | null;
  }>) {
  const { mine, status, version } = pass;
  const open = status === "submitted";
  const decides = open || status === "approved";
  const revoke =
    status === "issued" ? "Revoke the pass" : "Revoke later passes";
  return (
    <div className="max-w-xl space-y-4">
      {decides ? <Before pass={pass} /> : null}
      {!mine && open && can.has("passes.applications.approve") ? (
        <Approve api={api} level={level} pass={pass} />
      ) : null}
      {!mine && status === "approved" && can.has("passes.cards.issue") ? (
        <Issue api={api} level={level} pass={pass} previous={previous} />
      ) : null}
      {!mine && open && can.has("passes.applications.return") ? (
        <Reason
          api={`${api}/return`}
          button="Send it back"
          label="What the applicant must correct"
          title="Send it back for corrections"
          version={version}
        />
      ) : null}
      {!mine && decides && can.has("passes.applications.refuse") ? (
        <Reason
          api={`${api}/refuse`}
          button="Refuse it for good"
          label="Why it is refused. The applicant reads this."
          title="Refuse the application"
          version={version}
        />
      ) : null}
      {(status === "issued" || pass.to_collect) &&
      can.has("passes.cards.return") ? (
        <TakeBack api={api} pass={pass} />
      ) : null}
      {status === "issued" && can.has("passes.cards.lost") ? (
        <Reason
          api={`${api}/lost`}
          button="Report it lost"
          label="What happened"
          title="Report the card lost"
        />
      ) : null}
      {(status === "issued" || pass.has_issued_successors) &&
      can.has("passes.cards.revoke") ? (
        <Reason
          api={`${api}/revoke`}
          button={revoke}
          label="Why it is revoked"
          title={revoke}
        />
      ) : null}
    </div>
  );
}
