import type { CarparkMemberAccess } from "@barrelsgd/api-client";
import {
  addParkingMemberAction,
  setParkingAccessAction,
} from "@/app/(console)/organisations/parking-actions";
import type { ParkingAccess } from "@/lib/parking-form";
import { PARKING_ACCESS_LABELS } from "@/lib/parking-form";
import { ConsolePager } from "./console-pager";
import { ParkingSubmit } from "./parking-submit";

const FIELD = "min-h-11 w-full rounded-md border bg-background px-2.5 py-1.5";

function Reason() {
  return (
    <label className="grid gap-1 text-sm">
      Reason (10 to 500 characters)
      <textarea
        className={FIELD}
        maxLength={500}
        minLength={10}
        name="reason"
        required
        rows={2}
      />
    </label>
  );
}

function AccessSelect({
  current,
  options,
}: {
  current: ParkingAccess;
  options: readonly ParkingAccess[];
}) {
  return (
    <label className="grid gap-1 text-sm">
      Parking access
      <select className={FIELD} defaultValue={current} name="access" required>
        {options.map((value) => (
          <option key={value} value={value}>
            {PARKING_ACCESS_LABELS[value]}
          </option>
        ))}
      </select>
    </label>
  );
}

function Member({
  member,
  organisationId,
  page,
}: {
  member: CarparkMemberAccess;
  organisationId: string;
  page: number;
}) {
  const now = member.full_access
    ? "Can do everything (owner or admin)"
    : PARKING_ACCESS_LABELS[member.access];
  return (
    <li className="grid gap-1 rounded-md border p-3 text-sm">
      <p className="font-medium break-words">{member.full_name}</p>
      <p className="text-muted-foreground break-all">{member.email}</p>
      <p>
        {now}. {member.can_sign_in ? "Can sign in." : "Cannot sign in."}
      </p>
      {member.can_give_access && !member.full_access ? (
        <p>
          Can also give parking access to others. Saving any level here ends
          that, and the access they gave.
        </p>
      ) : null}
      {member.full_access && member.can_sign_in ? null : (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center underline">
            {member.full_access ? "Let them sign in" : "Change"}
            <span className="sr-only">: {member.full_name}</span>
          </summary>
          <form action={setParkingAccessAction} className="grid max-w-md gap-3">
            <input
              name="organisation_id"
              type="hidden"
              value={organisationId}
            />
            <input name="parking_page" type="hidden" value={page} />
            <input
              name="membership_id"
              type="hidden"
              value={member.membership_id}
            />
            {member.full_access ? (
              <input name="access" type="hidden" value="manager" />
            ) : (
              <AccessSelect
                current={member.access}
                options={["none", "attendant", "manager"]}
              />
            )}
            <Reason />
            <div>
              <ParkingSubmit>
                {member.full_access ? "Allow sign-in" : "Save access"}
                <span className="sr-only"> for {member.full_name}</span>
              </ParkingSubmit>
            </div>
          </form>
        </details>
      )}
    </li>
  );
}

/** Who may use Barrels Parking in one organisation, a page at a time. */
export function ParkingAccessPanel({
  count,
  notice,
  organisationId,
  page,
  pageSize,
  rows,
}: {
  count: number;
  notice?: { text: string; tone: string };
  organisationId: string;
  page: number;
  pageSize: number;
  rows: CarparkMemberAccess[];
}) {
  const lastPage = Math.max(1, Math.ceil(count / pageSize));
  const href = (target: number) =>
    `/organisations/${encodeURIComponent(organisationId)}?parking_page=${target}#parking-heading`;
  return (
    <section aria-labelledby="parking-heading" className="space-y-3">
      <h2 className="font-medium" id="parking-heading">
        Parking access ({count})
      </h2>
      <p className="text-muted-foreground max-w-prose text-sm">
        Giving access also lets the person sign in to the Parking app. Taking
        away their last access ends that, and lowering it also ends the parking
        access they gave to others.
      </p>
      {notice ? (
        <p
          className="rounded-md border px-3 py-2 text-sm"
          role={notice.tone === "problem" ? "alert" : "status"}
        >
          {notice.tone === "problem" ? "Problem: " : "Done: "}
          {notice.text}
        </p>
      ) : null}
      {rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {count > 0 ? "No members on this page." : "No active members."}
        </p>
      ) : (
        <ul className="grid gap-2">
          {rows.map((row) => (
            <Member
              key={row.membership_id}
              member={row}
              organisationId={organisationId}
              page={page}
            />
          ))}
        </ul>
      )}
      {lastPage > 1 ? (
        <ConsolePager
          count={count}
          label="Parking members pages"
          lastPage={lastPage}
          nextHref={page < lastPage ? href(page + 1) : undefined}
          page={page}
          previousHref={
            page > 1 ? href(Math.min(page - 1, lastPage)) : undefined
          }
        />
      ) : null}
      <form
        action={addParkingMemberAction}
        aria-labelledby="parking-add"
        className="grid max-w-md gap-3 rounded-md border p-3"
      >
        <h3 className="text-sm font-medium" id="parking-add">
          Add a person to Parking
        </h3>
        <p className="text-muted-foreground text-sm">
          They need a Barrels account with a verified email address. They join
          the organisation as an ordinary member.
        </p>
        <input name="organisation_id" type="hidden" value={organisationId} />
        <label className="grid gap-1 text-sm">
          Email or account id
          <input autoComplete="off" className={FIELD} name="user" required />
        </label>
        <AccessSelect current="attendant" options={["attendant", "manager"]} />
        <Reason />
        <div>
          <ParkingSubmit>Add to Parking</ParkingSubmit>
        </div>
      </form>
    </section>
  );
}
