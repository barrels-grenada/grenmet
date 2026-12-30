import type { TrainingEmployeePublic } from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { AddTrainingRecord } from "@/components/add-training-record";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { TrainingTabs } from "@/components/training-tabs";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import {
  loadTrainingEmployees,
  loadTrainingRecords,
  loadTrainingRequirements,
  TRAINING_PAGE_SIZE,
} from "@/lib/hr-training";
import { lessonsOn } from "@/lib/lessons-switch";
import { formatRecordDate } from "@/lib/my-record-format";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith, isUuid, pickPage } from "@/lib/page-query";

export const metadata: Metadata = {
  title: "Training",
};

export const dynamic = "force-dynamic";

interface TrainingProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{
    archived?: QueryValue;
    page?: QueryValue;
    person?: QueryValue;
    search?: QueryValue;
  }>;
}

function href(slug: string, params: Record<string, string | undefined>): Route {
  return hrefWith(`/${slug}/training`, params);
}

/**
 * Training records at `/<orgSlug>/training`: find a person in the training
 * scope, read their history and add a record. FastAPI decides who is listed and
 * who may add. Archiving a wrong record stays in the staff portal.
 */
export default async function TrainingPage({
  params,
  searchParams,
}: TrainingProps) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(orgSlug, "training");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const portal = portalHref(env.GAA_ADMIN_APP_URL, "/hr/training");
  const search = (first(query.search) ?? "").trim().slice(0, 100);
  const page = pickPage(query.page);
  const people = await loadTrainingEmployees(
    accessToken,
    organisation.id,
    search,
    page
  );
  const person = first(query.person) ?? "";
  const personId = isUuid(person) ? person : "";
  const records = personId
    ? await loadTrainingRecords(
        accessToken,
        organisation.id,
        personId,
        first(query.archived) === "1"
      )
    : null;
  // Only suggestions for the course name; the form works without them.
  const required = personId
    ? await loadTrainingRequirements(accessToken, organisation.id)
    : null;
  const courses = required?.ok
    ? [...new Set(required.value.data.map((item) => item.course_name))].sort()
    : [];

  const lessons = await lessonsOn();
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Training"
      >
        <p className="text-muted-foreground text-sm">
          Training outcomes recorded by HR. Completion does not certify
          competency for a duty.
        </p>
      </MyScreenHeader>
      <TrainingTabs
        current="records"
        lessons={lessons}
        orgSlug={organisation.slug}
      />
      {people.ok ? (
        <>
          <form
            action={`/${organisation.slug}/training`}
            className="flex flex-wrap items-end gap-3"
            method="get"
          >
            <label>
              Find an employee
              <input
                className="border-input bg-background block rounded-md border p-2 text-sm"
                defaultValue={search}
                maxLength={100}
                name="search"
                placeholder="Search by name"
              />
            </label>
            <button
              className="bg-primary text-primary-foreground inline-flex min-h-11 items-center rounded-md px-4 text-sm font-medium"
              type="submit"
            >
              Search
            </button>
          </form>
          <People
            count={people.value.count}
            page={page}
            people={people.value.data}
            personId={personId}
            search={search}
            slug={organisation.slug}
          />
          {personId && records ? (
            <History
              archived={first(query.archived) === "1"}
              canCreate={
                people.value.data.find((p) => p.user_id === personId)
                  ?.can_create ?? false
              }
              courses={courses}
              lessons={lessons}
              personId={personId}
              personName={
                people.value.data.find((p) => p.user_id === personId)?.name
              }
              portal={portal}
              query={{ page: first(query.page), search: first(query.search) }}
              records={records}
              slug={organisation.slug}
            />
          ) : null}
        </>
      ) : (
        <Unavailable notGranted={people.reason === "not-granted"} />
      )}
    </OrganisationPage>
  );
}

function Unavailable({ notGranted }: { notGranted: boolean }) {
  if (notGranted) {
    return (
      <p className="text-muted-foreground">
        Training records are open only to people given training access in this
        organisation. Ask the owner of this organisation if you need it.
      </p>
    );
  }
  return (
    <p className="text-muted-foreground" role="alert">
      We could not load the employees just now. Refresh the page to try again.
    </p>
  );
}

function People({
  count,
  page,
  people,
  personId,
  search,
  slug,
}: {
  count: number;
  page: number;
  people: TrainingEmployeePublic[];
  personId: string;
  search: string;
  slug: string;
}) {
  const pages = Math.max(1, Math.ceil(count / TRAINING_PAGE_SIZE));
  return (
    <section aria-labelledby="training-people-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="training-people-heading">
        Employees
      </h2>
      <p className="text-muted-foreground text-sm">
        Only employees within your training access are listed.
      </p>
      {people.length === 0 ? (
        <p className="text-muted-foreground">No matching employees.</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {people.map((person) => (
            <li key={person.user_id}>
              <Link
                aria-current={person.user_id === personId ? "true" : undefined}
                className="border-input aria-[current=true]:bg-muted inline-flex min-h-11 items-center rounded-md border px-3 text-sm"
                href={href(slug, {
                  page: page > 1 ? String(page) : undefined,
                  person: person.user_id,
                  search,
                })}
              >
                {person.name} · {person.department_id}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <nav
        aria-label="Employee pages"
        className="flex items-center gap-4 text-sm"
      >
        {page > 1 ? (
          <Link
            className="inline-flex min-h-11 items-center underline underline-offset-4"
            href={href(slug, { page: String(page - 1), search })}
          >
            Previous employees
          </Link>
        ) : null}
        <span>
          Page {page} of {pages}
        </span>
        {page < pages ? (
          <Link
            className="inline-flex min-h-11 items-center underline underline-offset-4"
            href={href(slug, { page: String(page + 1), search })}
          >
            Next employees
          </Link>
        ) : null}
      </nav>
    </section>
  );
}

function History({
  archived,
  canCreate,
  courses,
  lessons,
  personId,
  personName,
  portal,
  query,
  records,
  slug,
}: {
  archived: boolean;
  canCreate: boolean;
  courses: string[];
  lessons: boolean;
  personId: string;
  personName: string | undefined;
  portal: string | undefined;
  records: Awaited<ReturnType<typeof loadTrainingRecords>>;
  query: { page?: string; search?: string };
  slug: string;
}) {
  const base = { ...query, person: personId };
  return (
    <section aria-labelledby="training-history-heading" className="space-y-3">
      <h2 className="text-xl font-medium" id="training-history-heading">
        {personName ? `${personName}: training history` : "Training history"}
      </h2>
      <Link
        className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
        href={href(slug, { ...base, archived: archived ? undefined : "1" })}
      >
        {archived ? "Hide archived records" : "Include archived records"}
      </Link>
      {lessons ? (
        <Link
          className="ml-6 inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          href={`/${slug}/training/lessons/record?person=${personId}` as Route}
        >
          Lesson record to print
        </Link>
      ) : null}
      {records.ok ? (
        <>
          {records.value.data.length === 0 ? (
            <p className="text-muted-foreground">No training records found.</p>
          ) : (
            <ul className="divide-border divide-y rounded-lg border">
              {records.value.data.map((record) => (
                <li className="space-y-0.5 px-4 py-3 text-sm" key={record.id}>
                  <p className="font-medium">{record.course_name}</p>
                  <p className="text-muted-foreground">
                    {record.provider} · {formatRecordDate(record.completed_on)}{" "}
                    · {record.result}
                    {record.expires_on
                      ? ` · expires ${formatRecordDate(record.expires_on)}`
                      : ""}
                  </p>
                  {record.archived_at ? (
                    <p className="text-muted-foreground">
                      Archived
                      {record.archive_reason
                        ? `: ${record.archive_reason}`
                        : ""}
                    </p>
                  ) : null}
                  {record.notes ? <p>{record.notes}</p> : null}
                </li>
              ))}
            </ul>
          )}
          {records.value.count > records.value.data.length ? (
            <p className="text-muted-foreground text-sm">
              Showing the newest {records.value.data.length} of{" "}
              {records.value.count} records. Older records are in the staff
              portal.
            </p>
          ) : null}
          <p className="text-muted-foreground text-sm">
            To archive a wrong record, use the staff portal.
            {portal ? (
              <>
                {" "}
                <a className="underline underline-offset-4" href={portal}>
                  Open training in the staff portal
                </a>
              </>
            ) : null}
          </p>
        </>
      ) : (
        <p className="text-muted-foreground" role="alert">
          {records.reason === "not-granted"
            ? "You cannot see this person's training history."
            : "We could not load the training history just now. Refresh the page to try again."}
        </p>
      )}
      {canCreate ? (
        <AddTrainingRecord
          courses={courses}
          key={personId}
          orgSlug={slug}
          userId={personId}
        />
      ) : null}
    </section>
  );
}
