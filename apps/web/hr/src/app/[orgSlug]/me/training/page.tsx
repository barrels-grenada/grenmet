import type { Metadata, Route } from "next";
import Link from "next/link";
import { LessonList } from "@/components/lesson-list";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import { PersonTraining } from "@/components/training-matrix";
import { loadProgress } from "@/lib/hr-lessons";
import {
  loadTrainingMatrix,
  loadTrainingRecords,
  TRAINING_PAGE_SIZE,
} from "@/lib/hr-training";
import { leftWords, lessonTitle } from "@/lib/lesson-level";
import { lessonsOn } from "@/lib/lessons-switch";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";
import type { QueryValue } from "@/lib/page-query";
import { hrefWith, pickPage } from "@/lib/page-query";
import { reminderWords } from "@/lib/training-status";

export const metadata: Metadata = {
  title: "My training",
};

export const dynamic = "force-dynamic";

interface MyTrainingProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ page?: QueryValue }>;
}

/** The person's own required training and history at `/<orgSlug>/me/training`. */
export default async function MyTrainingPage({
  params,
  searchParams,
}: MyTrainingProps) {
  const { orgSlug } = await params;
  const page = pickPage((await searchParams).page);
  const gate = await openMyScreen(orgSlug, "me/training");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const lessons = await lessonsOn();
  // The history does not depend on the matrix: somebody who left is not in the
  // matrix and keeps their records.
  const [load, records, progress] = await Promise.all([
    loadTrainingMatrix(accessToken, organisation.id, { ownOnly: true }),
    loadTrainingRecords(accessToken, organisation.id, null, false, {
      page,
      size: TRAINING_PAGE_SIZE,
    }),
    lessons
      ? loadProgress(accessToken, organisation.id, { ownOnly: true })
      : null,
  ]);
  const me = load.ok ? load.value.data[0] : undefined;
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My training"
      >
        {load.ok ? (
          <p className="text-muted-foreground text-sm">
            {reminderWords(load.value.reminder_days)}
          </p>
        ) : null}
      </MyScreenHeader>
      {load.ok ? null : (
        <p className="text-muted-foreground" role="alert">
          We could not load the training you need just now. Refresh the page to
          try again.
        </p>
      )}
      {load.ok && !me ? (
        <p className="text-muted-foreground">
          Nothing is listed for you now. The training you need shows here from
          your first day at work until your last.
        </p>
      ) : null}
      {load.ok && me ? (
        <section aria-labelledby="needed-heading" className="space-y-3">
          <h2 className="text-lg font-semibold" id="needed-heading">
            Training I need
          </h2>
          <PersonTraining cells={me.cells} courses={load.value.courses} />
        </section>
      ) : null}
      {progress ? (
        <Lessons orgSlug={organisation.slug} progress={progress} />
      ) : null}
      <History
        page={page}
        path={`/${organisation.slug}/me/training`}
        records={records}
      />
    </OrganisationPage>
  );
}

/** The person's paths and the other lessons they can read in their department. */
function Lessons({
  orgSlug,
  progress,
}: {
  orgSlug: string;
  progress: Awaited<ReturnType<typeof loadProgress>>;
}) {
  const mine = progress.ok ? progress.value.data[0] : undefined;
  const unavailable = !progress.ok && progress.reason === "unavailable";
  const otherLessons =
    progress.ok && mine
      ? progress.value.lessons.filter(
          (lesson) => !mine.cells.some((cell) => cell.lesson_id === lesson.id)
        )
      : [];
  return (
    <section aria-labelledby="lessons-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="lessons-heading">
        My lessons
      </h2>
      <Link
        className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
        href={`/${orgSlug}/training/lessons/record` as Route}
      >
        My lesson record to print
      </Link>
      {unavailable ? (
        <p className="text-muted-foreground" role="alert">
          We could not load your lessons just now. Refresh the page to try
          again.
        </p>
      ) : null}
      {unavailable || mine ? null : (
        <p className="text-muted-foreground">No current lessons to show.</p>
      )}
      {progress.ok && mine && mine.cells.length > 0 ? (
        <>
          <p className="text-muted-foreground text-sm">
            {leftWords(mine.left, mine.cells.length)}. A colleague who can teach
            a lesson records how far you came.
          </p>
          <LessonList
            cells={mine.cells}
            lessons={progress.value.lessons}
            orgSlug={orgSlug}
          />
        </>
      ) : null}
      {otherLessons.length > 0 ? (
        <>
          <h3 className="font-semibold">Other lessons in my department</h3>
          <ul>
            {otherLessons.map((lesson) => (
              <li className="[overflow-wrap:anywhere]" key={lesson.id}>
                <Link
                  className="inline-block min-h-11 py-2 text-sm underline underline-offset-4"
                  href={`/${orgSlug}/training/lessons/${lesson.id}` as Route}
                >
                  {lessonTitle(lesson)}
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

function History({
  page,
  path,
  records,
}: {
  page: number;
  path: string;
  records: Awaited<ReturnType<typeof loadTrainingRecords>>;
}) {
  return (
    <section aria-labelledby="history-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="history-heading">
        Training I have done
      </h2>
      {records.ok ? null : (
        <p className="text-muted-foreground" role="alert">
          We could not load your training history just now. Refresh the page to
          try again.
        </p>
      )}
      {records.ok && records.value.count === 0 ? (
        <p className="text-muted-foreground">
          HR has not recorded any training for you yet.
        </p>
      ) : null}
      {records.ok && records.value.data.length > 0 ? (
        <ul className="divide-border divide-y rounded-lg border">
          {records.value.data.map((record) => (
            <li className="space-y-0.5 px-4 py-3 text-sm" key={record.id}>
              <p className="font-medium break-words">{record.course_name}</p>
              <p className="text-muted-foreground">
                {record.provider} · {formatRecordDate(record.completed_on)} ·{" "}
                {codeLabel(record.result)}
                {record.expires_on
                  ? ` · until ${formatRecordDate(record.expires_on)}`
                  : ""}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {records.ok ? (
        <PageLinks
          hrefFor={(next) => hrefWith(path, { page: String(next) })}
          label="History pages"
          page={page}
          pages={Math.ceil(records.value.count / TRAINING_PAGE_SIZE)}
        />
      ) : null}
    </section>
  );
}
