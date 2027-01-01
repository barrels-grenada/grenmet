import type { TenancyContact } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { CARD } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import { Text } from "@/components/tenancies/fields";
import { loadContacts } from "@/lib/tenancies/data";

export const dynamic = "force-dynamic";

// No names of people in the browser's title.
export const metadata: Metadata = { title: "Contacts" };

/** Empty places under the people who are on the list. */
const SPARE = 2;
const MOST = 50;

function Person({
  person,
  row,
}: Readonly<{ person?: TenancyContact; row: number }>) {
  return (
    <fieldset className={CARD}>
      <legend className="max-w-full font-semibold">
        {person ? person.name : "Another person"}
      </legend>
      <Text
        label="Name"
        most={120}
        name={`name.${row}`}
        required={false}
        value={person?.name}
      />
      <Text
        hint="For example manager or key holder."
        label="Role at the company"
        most={120}
        name={`role.${row}`}
        required={false}
        value={person?.role}
      />
      <Text
        label="Email"
        most={254}
        name={`email.${row}`}
        optional
        type="email"
        value={person?.email ?? ""}
      />
      <Text
        label="Phone"
        most={40}
        name={`phone.${row}`}
        optional
        type="tel"
        value={person?.phone ?? ""}
      />
    </fieldset>
  );
}

export default async function ContactsPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const base = `/${encodeURIComponent(org)}/tenancies`;
  return (
    <ReportFrame
      load={(token) => loadContacts(token, org, id)}
      org={org}
      part="Tenants"
      path={`/${org}/tenancies/companies/${id}`}
      title="contacts"
      what="The contacts"
    >
      {({ can, company, contacts, revision }) => (
        <>
          <a className={LINK} href={`${base}/companies`}>
            Companies
          </a>
          <h1 className="text-2xl font-semibold break-words">
            Contacts of {company.company_name}
          </h1>
          {can.has("tenancies.contacts.update") ? (
            <KeptForm
              action={`/api/org${base}/register/contacts`}
              className="max-w-xl"
              comesBack
              key={revision}
            >
              <input name="record" type="hidden" value={id} />
              <input name="revision" type="hidden" value={revision} />
              <p>
                Everybody here needs a name and a role. To take a person off,
                empty all four fields. For more people, save first.
              </p>
              {contacts.map((person, row) => (
                <Person
                  key={`${person.name} ${person.email}`}
                  person={person}
                  row={row}
                />
              ))}
              {Array.from(
                { length: Math.min(SPARE, MOST - contacts.length) },
                (_, spare) => contacts.length + spare
              ).map((row) => (
                <Person key={row} row={row} />
              ))}
              <button className={BUTTON} type="submit">
                Save the contacts
              </button>
            </KeptForm>
          ) : (
            <ul className="divide-y">
              {contacts.map((person) => (
                <li
                  className="py-3 break-words"
                  key={`${person.name} ${person.email}`}
                >
                  {[person.name, person.role, person.email, person.phone]
                    .filter(Boolean)
                    .join(", ")}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </ReportFrame>
  );
}
