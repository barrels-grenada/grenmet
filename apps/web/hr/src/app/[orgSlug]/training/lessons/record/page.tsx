import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LessonRecord } from "@/components/lesson-record";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { WideOrganisationPage } from "@/components/organisation-page";
import { PrintButton } from "@/components/print-button";
import { loadLessonRecord } from "@/lib/hr-lessons";
import { lessonsOn } from "@/lib/lessons-switch";
import type { QueryValue } from "@/lib/page-query";
import { first, isUuid } from "@/lib/page-query";

export const metadata: Metadata = {
  title: "Lesson record",
};

export const dynamic = "force-dynamic";

interface LessonRecordProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ person?: QueryValue }>;
}

/**
 * One person's lessons to print for an audit, at
 * `/<orgSlug>/training/lessons/record?person=<id>`; without a person, one's own.
 * FastAPI decides who may open it: the person, their supervisor and HR.
 */
export default async function LessonRecordPage({
  params,
  searchParams,
}: LessonRecordProps) {
  if (!(await lessonsOn())) {
    notFound();
  }
  const { orgSlug } = await params;
  const person = first((await searchParams).person);
  if (person && !isUuid(person)) {
    notFound();
  }
  const gate = await openMyScreen(
    orgSlug,
    `training/lessons/record${person ? `?person=${person}` : ""}`
  );
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadLessonRecord(
    accessToken,
    organisation.id,
    person || undefined
  );
  return (
    <WideOrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Lesson record"
      >
        <Link
          className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          href={
            `/${organisation.slug}/${person ? "training/lessons" : "me/training"}` as Route
          }
        >
          {person ? "Back to the lessons" : "Back to my training"}
        </Link>
      </MyScreenHeader>
      {load.ok ? (
        <>
          <div>
            <PrintButton />
          </div>
          <LessonRecord
            organisationName={organisation.name}
            record={load.value}
          />
        </>
      ) : (
        <p className="text-muted-foreground" role="alert">
          {load.reason === "not-granted"
            ? "You cannot see this person's lesson record. It is open to the person, their supervisor and HR."
            : "We could not load the lesson record just now. Refresh the page to try again."}
        </p>
      )}
    </WideOrganisationPage>
  );
}
