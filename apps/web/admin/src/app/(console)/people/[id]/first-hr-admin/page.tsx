import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { env } from "@/lib/env";
import { listHrEmployers, readAdminPerson } from "@/lib/roles-api";
import { unreadable } from "@/lib/roles-errors";
import { isUuid } from "@/lib/roles-form";
import { requireGate } from "@/lib/staff-gate";
import { STEP_UP_CODE_PATTERN } from "@/lib/step-up";
import { appoint } from "./actions";

export const metadata = { title: "First HR administrator" };
const notices = new Map([
  ["code", "Enter a fresh authenticator code and confirm again."],
  [
    "proof",
    "We could not verify the code. Wait a moment or sign in again with your authenticator.",
  ],
  [
    "taken",
    "This organisation already has an HR administrator. Give roles in Barrels HR.",
  ],
  ["verify", "This person needs to verify their email first."],
  [
    "failed",
    "We could not confirm this appointment. Check the account and the organisation in Barrels HR.",
  ],
]);

async function content(
  id: string,
  token: string,
  org?: string,
  notice?: string
) {
  const person = await readAdminPerson(token, id);
  if (person.status === "inactive")
    return <p>This account is closed or inactive.</p>;
  if (person.status === "pending")
    return <p>This account still needs staff approval.</p>;
  const name = person.full_name || person.email;
  if (notice === "appointed") {
    const held = person.assignments?.find(
      (a) => a.organisation_id === org && a.role_name === "hr-admin"
    );
    return held ? (
      <div role="status">
        <p>
          {name} is now HR administrator of {held.organisation_name || org}.
        </p>
        <p>They can sign in to Barrels HR and choose this organisation.</p>
      </div>
    ) : (
      <p role="alert">
        We could not confirm a current appointment. Check the person’s roles.
      </p>
    );
  }
  const employers = await listHrEmployers(token);
  if (!employers.length) return <p>No active organisations have HR.</p>;
  const message = notices.get(notice ?? "");
  return (
    <>
      <p>
        Appoint {name} ({person.email}) to manage HR for one organisation.
      </p>
      {message ? <p role="alert">{message}</p> : null}
      <form action={appoint.bind(null, id)} className="space-y-5">
        <fieldset>
          <legend className="font-medium">Organisation</legend>
          {employers.map((o) => (
            <label className="flex min-h-11 items-center gap-3" key={o.id}>
              <input
                defaultChecked={o.id === org && !o.has_hr_admin}
                disabled={Boolean(o.has_hr_admin)}
                name="org"
                required
                type="radio"
                value={o.id}
              />
              <span className="min-w-0">
                {o.name}
                {o.has_hr_admin ? " already has an HR administrator." : ""}
              </span>
            </label>
          ))}
        </fieldset>
        {employers.some((o) => !o.has_hr_admin) ? (
          <>
            <label className="block max-w-xs" htmlFor="appointment-code">
              Authenticator code
              <Input
                autoComplete="one-time-code"
                id="appointment-code"
                inputMode="numeric"
                name="code"
                pattern={STEP_UP_CODE_PATTERN}
                required
              />
            </label>
            <Button type="submit">Confirm appointment</Button>
          </>
        ) : null}
      </form>
    </>
  );
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ notice?: string; org?: string }>;
}) {
  const { id } = await params;
  const gate = await requireGate(`/people/${id}/first-hr-admin`);
  if (!isUuid(id) || gate.status !== "staff" || !gate.isSuperuser) notFound();
  const { org, notice } = await searchParams;
  return (
    <>
      <PageHeader
        description={
          <Link className="underline" href={`/people/${id}`}>
            Back to person
          </Link>
        }
        title="First HR administrator"
      />
      <section className="max-w-xl space-y-4 wrap-anywhere">
        {gate.userId === id ? (
          <p>You cannot appoint yourself.</p>
        ) : (
          await content(id, gate.accessToken, org, notice).catch((error) => (
            <p role="alert">{unreadable(error, "admin-people")}</p>
          ))
        )}
        <p>
          Give further roles in{" "}
          <a className="underline" href={env.HR_APP_URL}>
            Barrels HR
          </a>
          .
        </p>
      </section>
    </>
  );
}
