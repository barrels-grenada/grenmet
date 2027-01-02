import { randomUUID } from "node:crypto";
import type { KeyPublic, VehiclePublic } from "@barrelsgd/api-client";
import { BUTTON, FIELD, LINK } from "@/components/controls";
import { CARD, Fold } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { SHOWN_FIELD } from "@/lib/fleet/inputs";
import type { Colleagues } from "@/lib/fleet/keys";
import { toLocalInput } from "@/lib/log-day";

const LONGEST = 2000;

type KeyForm = Readonly<{ api: string; item: KeyPublic }>;

function Custody({ item }: Readonly<{ item: KeyPublic }>) {
  return (
    <input name="custody_id" type="hidden" value={item.custody_id ?? ""} />
  );
}

function Colleague({
  others: { leftOut, people },
  without,
}: Readonly<{ others: Colleagues; without: string | null }>) {
  return (
    <label className="block">
      Colleague
      <select className={FIELD} defaultValue="" name="holder_user_id" required>
        <option value="">Choose…</option>
        {people
          .filter(({ id }) => id !== without)
          .map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
      </select>
      {leftOut > 0 ? (
        <span className="text-muted-foreground">
          {leftOut} more people are not in this list: their account shows no
          name.
        </span>
      ) : null}
    </label>
  );
}

function Contractor() {
  return (
    <>
      <label className="block">
        Name
        <input className={FIELD} maxLength={160} name="holder_name" required />
      </label>
      <label className="block">
        Company
        <input
          className={FIELD}
          maxLength={160}
          name="holder_company"
          required
        />
      </label>
    </>
  );
}

function DueAndNote({ item }: Readonly<{ item: KeyPublic }>) {
  const due = item.due_back_at ? toLocalInput(new Date(item.due_back_at)) : "";
  return (
    <>
      <label className="block">
        Due back, Grenada time (optional)
        <input
          className={FIELD}
          defaultValue={due}
          name="due_back_at"
          type="datetime-local"
        />
        {due ? (
          <span className="text-muted-foreground">
            From the present loan. Change it if the new holder gets longer.
          </span>
        ) : null}
      </label>
      <input name={`${SHOWN_FIELD}due_back_at`} type="hidden" value={due} />
      <Note />
    </>
  );
}

function Note() {
  return (
    <label className="block">
      Note (optional)
      <textarea className={FIELD} maxLength={LONGEST} name="note" rows={2} />
    </label>
  );
}

/** Sign a key out, or at the desk move it from one holder to the next. */
export function Give({
  api,
  item,
  mine,
  others,
}: KeyForm &
  Readonly<{
    /** A colleague gets an own key as an offer (`OfferKey`), so not from here. */
    mine: boolean;
    others: Colleagues;
  }>) {
  const out = item.status === "out";
  const action = `${api}/${out ? "hand-over" : "sign-out"}`;
  const verb = out ? "Hand it over" : "Sign it out";
  return (
    <>
      {mine ? null : (
        <Fold title={`${verb} to a colleague`}>
          <KeptForm
            action={action}
            className={CARD}
            comesBack
            draftKey="colleague"
            once={randomUUID()}
          >
            {out ? <Custody item={item} /> : null}
            <Colleague others={others} without={item.holder_user_id} />
            <DueAndNote item={item} />
            <button className={BUTTON} type="submit">
              {verb}
            </button>
          </KeptForm>
        </Fold>
      )}
      <Fold title={`${verb} to another company`}>
        <KeptForm
          action={action}
          className={CARD}
          comesBack
          draftKey="company"
          once={randomUUID()}
        >
          {out ? <Custody item={item} /> : null}
          <Contractor />
          <DueAndNote item={item} />
          <button className={BUTTON} type="submit">
            {verb}
          </button>
        </KeptForm>
      </Fold>
    </>
  );
}

/** Back in storage: returned by its holder, or found again. */
export function BackIn({ api, item }: KeyForm) {
  const found = item.status === "lost";
  return (
    <KeptForm
      action={`${api}/${found ? "found" : "take-back"}`}
      once={randomUUID()}
    >
      <Custody item={item} />
      {found ? null : (
        <input name="loan_id" type="hidden" value={item.loan_id ?? ""} />
      )}
      <button className={BUTTON} type="submit">
        {found ? "It was found and is back in storage" : "Take it back"}
      </button>
    </KeptForm>
  );
}

export function Lost({ api, item }: KeyForm) {
  return (
    <Fold title="Report it lost">
      <KeptForm
        action={`${api}/lost`}
        className={CARD}
        comesBack
        once={randomUUID()}
      >
        <Custody item={item} />
        <label className="block">
          What happened
          <textarea
            className={FIELD}
            maxLength={LONGEST}
            name="reason"
            required
            rows={2}
          />
        </label>
        <button className={BUTTON} type="submit">
          Report it lost
        </button>
      </KeptForm>
    </Fold>
  );
}

export function RetireKey({ api }: Readonly<{ api: string }>) {
  return (
    <Fold title="Retire the key">
      <KeptForm action={`${api}/retire`} className={CARD} comesBack>
        <p>A retired key cannot come back, and its number stays taken.</p>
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
    </Fold>
  );
}

function Reply({
  api,
  className,
  item,
  step,
  words,
}: KeyForm & Readonly<{ className: string; step: string; words: string }>) {
  return (
    <KeptForm action={`${api}/${step}`} once={randomUUID()}>
      <input name="loan_id" type="hidden" value={item.loan_id ?? ""} />
      <input name="offer_id" type="hidden" value={item.offer_id ?? ""} />
      <button className={className} type="submit">
        {words}
        <span className="sr-only">: {item.number}</span>
      </button>
    </KeptForm>
  );
}

export function AnswerOffer({ api, item }: KeyForm) {
  return (
    <div className="flex flex-wrap items-start gap-3">
      <Reply
        api={api}
        className={BUTTON}
        item={item}
        step="accept"
        words="I have it now"
      />
      <Reply
        api={api}
        className={LINK}
        item={item}
        step="decline"
        words="I do not take it"
      />
    </div>
  );
}

export function TakeBackOffer({ api, item }: KeyForm) {
  return (
    <Reply
      api={api}
      className={LINK}
      item={item}
      step="withdraw"
      words="Take the offer back"
    />
  );
}

export function OfferKey({
  api,
  item,
  others,
}: KeyForm & Readonly<{ others: Colleagues }>) {
  return (
    <Fold title="Pass it to a colleague">
      <KeptForm
        action={`${api}/offer`}
        className={CARD}
        comesBack
        once={randomUUID()}
      >
        <Custody item={item} />
        <Colleague others={others} without={item.holder_user_id} />
        <p>
          Your colleague gets a message and has to accept. Until then the key is
          yours.
        </p>
        <button className={BUTTON} type="submit">
          Offer the key
        </button>
      </KeptForm>
    </Fold>
  );
}

/** What can be changed on a key. Each field also sends what the page showed. */
export function KeyFields({
  item,
  seesPlaces,
  vehicles,
}: Readonly<{
  item: KeyPublic | null;
  /** Whether this person may read what keys open. */
  seesPlaces: boolean;
  vehicles: VehiclePublic[] | null;
}>) {
  const shown = (name: "note" | "opens" | "vehicle_id") =>
    item ? (
      <input
        name={`${SHOWN_FIELD}${name}`}
        type="hidden"
        value={item[name] ?? ""}
      />
    ) : null;
  return (
    <>
      <label className="block">
        What it opens (optional)
        <textarea
          className={FIELD}
          defaultValue={item?.opens ?? ""}
          maxLength={LONGEST}
          name="opens"
          rows={2}
        />
        <span className="text-muted-foreground">
          {item && !seesPlaces
            ? "You may not read what stands here now. What you write replaces it."
            : "Only people with a separate right can read this."}
        </span>
        {shown("opens")}
      </label>
      {vehicles ? (
        <label className="block">
          Vehicle it belongs to (optional)
          <select
            className={FIELD}
            defaultValue={item?.vehicle_id ?? ""}
            name="vehicle_id"
          >
            <option value="">No vehicle</option>
            {item?.vehicle_id &&
            !vehicles.some((v) => v.id === item.vehicle_id) ? (
              <option value={item.vehicle_id}>Current vehicle</option>
            ) : null}
            {vehicles
              .filter(
                (v) => v.status !== "retired" || v.id === item?.vehicle_id
              )
              .map((v) => (
                <option key={v.id} value={v.id}>
                  {v.number}, {v.name}
                </option>
              ))}
          </select>
          {shown("vehicle_id")}
        </label>
      ) : null}
      <label className="block">
        Note (optional)
        <textarea
          className={FIELD}
          defaultValue={item?.note ?? ""}
          maxLength={LONGEST}
          name="note"
          rows={2}
        />
        <span className="text-muted-foreground">
          Everybody who sees the key reads this. Do not write here what it
          opens.
        </span>
        {shown("note")}
      </label>
    </>
  );
}
