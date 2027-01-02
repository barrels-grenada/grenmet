"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { FormEvent } from "react";
import { useEffect, useId, useState } from "react";
import { changeAccessAction } from "@/app/[orgSlug]/staff/[userId]/access/actions";
import { AccountForm } from "@/components/account-form";
import { CodeField } from "@/components/job-role-fields";
import { SELECT_CLASS, SetupMessage } from "@/components/setup-field";
import type { JobRolesState } from "@/lib/job-roles-state";
import { JOB_ROLES_IDLE } from "@/lib/job-roles-state";
import type {
  HeldAccess,
  OfferedRole,
  StaffAccess,
} from "@/lib/staff-access-model";
import { useKeptForm } from "@/lib/use-kept-form";

const DAY = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  timeZone: "America/Grenada",
  year: "numeric",
});

const TOGGLE =
  "border-input hover:bg-muted peer-focus-visible:outline-ring min-h-11 cursor-pointer items-center rounded-md border px-4 text-sm font-semibold peer-focus-visible:outline-2";
const ROW =
  "flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 border-t p-4 first:border-t-0";

/**
 * A native checkbox that looks like a button, so the choice is sent and shown also
 * with scripts off.
 */
function Toggle({
  id,
  label,
  name,
  off,
  value,
}: {
  id: string;
  label: string;
  name: string;
  off: string;
  value: string;
}) {
  return (
    <>
      <input
        aria-label={label}
        className="peer sr-only"
        id={id}
        name={name}
        type="checkbox"
        value={value}
      />
      <label
        className={`${TOGGLE} inline-flex peer-checked:hidden`}
        htmlFor={id}
      >
        {off}
      </label>
      <label
        className={`${TOGGLE} bg-muted hidden peer-checked:inline-flex`}
        htmlFor={id}
      >
        Undo
      </label>
    </>
  );
}

function HeldRow({ id, item }: { id: string; item: HeldAccess }) {
  const until = item.until
    ? `until ${DAY.format(new Date(item.until))}`
    : "no end date";
  return (
    <li className={ROW}>
      <div className="min-w-0 flex-1 basis-56 wrap-anywhere">
        <p className="font-semibold">{item.title}</p>
        <p className="text-muted-foreground text-sm">
          {item.description ? `${item.description}. ` : ""}
          {item.reach}, {until}.
        </p>
      </div>
      {item.working ? null : (
        <span className="bg-muted rounded-full px-3 py-0.5 text-xs">
          Not working now
        </span>
      )}
      {item.fixed ? (
        <span className="text-muted-foreground text-sm">{item.fixed}</span>
      ) : (
        <div className="flex">
          <Toggle
            id={id}
            label={`Take away ${item.title}`}
            name={item.kind === "grant" ? "ungrant" : "take"}
            off="Take away"
            value={item.assignmentId}
          />
        </div>
      )}
    </li>
  );
}

function OfferRow({
  department,
  id,
  role,
}: {
  department: string | null;
  id: string;
  role: OfferedRole;
}) {
  const blocked = role.departmentOnly && !department;
  return (
    <li className={`${ROW} group`}>
      <div className="min-w-0 flex-1 basis-56 wrap-anywhere">
        <p className="font-semibold">{role.title}</p>
        <p className="text-muted-foreground text-sm">{role.description}</p>
      </div>
      {blocked ? (
        <span className="text-muted-foreground text-sm">
          Needs a department on the staff record
        </span>
      ) : (
        <div className="flex">
          <Toggle
            id={id}
            label={`Give ${role.title}`}
            name={role.kind === "grant" ? "grant" : "give"}
            off="Give"
            value={role.roleId}
          />
        </div>
      )}
      {blocked ? null : (
        <div className="hidden w-full flex-wrap gap-3 group-has-[input:checked]:flex">
          {role.kind === "grant" ? null : (
            <label className="grid gap-1 text-sm" htmlFor={`${id}-scope`}>
              Where it applies
              <select
                className={SELECT_CLASS}
                id={`${id}-scope`}
                name={`scope:${role.roleId}`}
              >
                {role.departmentOnly ? null : (
                  <option value="SELF">Own records only</option>
                )}
                {department ? (
                  <option value="DEPARTMENT">{department} department</option>
                ) : null}
                {role.departmentOnly ? null : (
                  <option value="ALL">All departments</option>
                )}
              </select>
            </label>
          )}
          <label className="grid gap-1 text-sm" htmlFor={`${id}-until`}>
            Last day (optional)
            <Input
              className="min-h-11"
              id={`${id}-until`}
              name={`until:${role.roleId}`}
              type="date"
            />
          </label>
        </div>
      )}
    </li>
  );
}

const CHANGE_BOXES = ["give", "grant", "take", "ungrant"]
  .map((name) => `input[name="${name}"]:checked`)
  .join(", ");

/** The names of what is ticked, for the bar at the foot of the page. */
function chosen(form: HTMLFormElement): string[] {
  return [...form.querySelectorAll<HTMLInputElement>(CHANGE_BOXES)].map(
    (box) => box.getAttribute("aria-label") ?? ""
  );
}

/**
 * One person's roles on one page: what they have, what can be given, and a bar at
 * the end that names the changes and takes the authenticator code. Nothing changes
 * before it is confirmed there.
 */
export function StaffAccessForm({
  access,
  department,
  departmentId,
  orgSlug,
  userId,
}: {
  access: StaffAccess;
  /** The person's department, or null. */
  department: string | null;
  departmentId: string | null;
  orgSlug: string;
  userId: string;
}) {
  const id = useId();
  const [changes, setChanges] = useState<string[]>([]);
  const { form, pending, state } = useKeptForm<JobRolesState>(
    changeAccessAction.bind(null, orgSlug, userId),
    JOB_ROLES_IDLE
  );
  // A save that stopped half way draws other rows: name only what is still ticked.
  useEffect(() => {
    if (form.ref.current && access) {
      setChanges(chosen(form.ref.current));
    }
  }, [access, form.ref]);
  const note = (event: FormEvent<HTMLFormElement>) =>
    setChanges(chosen(event.currentTarget));
  return (
    <AccountForm
      {...form}
      className="grid max-w-3xl gap-6"
      onChange={note}
      onReset={() => setChanges([])}
      state={state}
    >
      <input name="department" type="hidden" value={departmentId ?? ""} />
      <section aria-labelledby={`${id}-has`} className="grid gap-2">
        <h2 className="font-semibold" id={`${id}-has`}>
          Has now
        </h2>
        {access.held.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No roles in this organisation.
          </p>
        ) : (
          <ul className="rounded-xl border">
            {access.held.map((item) => (
              <HeldRow
                id={`${id}-take-${item.assignmentId}`}
                item={item}
                key={item.assignmentId}
              />
            ))}
          </ul>
        )}
      </section>
      {access.areas.map((area) => (
        <section
          aria-label={area.title}
          className="grid gap-2"
          key={area.title}
        >
          <h2 className="font-semibold">{area.title}</h2>
          <ul className="rounded-xl border">
            {area.roles.map((role) => (
              <OfferRow
                department={department}
                id={`${id}-give-${role.roleId}`}
                key={role.roleId}
                role={role}
              />
            ))}
          </ul>
        </section>
      ))}
      {changes.length === 0 ? null : (
        // The shell's own scroll box stops a sticky bar, so this one floats.
        <a
          className="bg-primary text-primary-foreground fixed right-4 bottom-24 z-20 inline-flex min-h-11 items-center rounded-full px-5 text-sm font-semibold shadow-lg md:bottom-6"
          href={`#${id}-confirm`}
        >
          {changes.length === 1 ? "1 change" : `${changes.length} changes`}: go
          to confirm
        </a>
      )}
      <div
        className="grid scroll-mt-20 gap-3 border-t pt-4 pb-16"
        id={`${id}-confirm`}
      >
        <p className="text-sm font-semibold wrap-anywhere">
          {changes.length === 0
            ? "Choose Give or Take away above."
            : changes.join(", ")}
        </p>
        <div className="flex flex-wrap items-start gap-3">
          <CodeField id={`${id}-code`} key={state.attempt} />
          <div className="flex gap-3 pt-5">
            <Button className="min-h-11" type="reset" variant="outline">
              Cancel
            </Button>
            <Button className="min-h-11" type="submit">
              {pending ? "Saving…" : "Confirm changes"}
            </Button>
          </div>
        </div>
        <SetupMessage state={state} />
      </div>
    </AccountForm>
  );
}
