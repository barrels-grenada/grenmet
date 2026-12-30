import type { TrainingLessonDetail } from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LessonTextForm } from "@/components/course-forms";
import { LessonCheck } from "@/components/lesson-check";
import { LessonText } from "@/components/lesson-text";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { loadLesson } from "@/lib/hr-lessons";
import { checkWords, lessonTitle } from "@/lib/lesson-level";
import { lessonsOn } from "@/lib/lessons-switch";
import { isUuid } from "@/lib/page-query";

export const metadata: Metadata = {
  title: "Lesson",
};

export const dynamic = "force-dynamic";

const LINK_CLASS =
  "inline-flex min-h-11 cursor-pointer items-center text-sm font-medium underline underline-offset-4";

interface LessonProps {
  params: Promise<{ lessonId: string; orgSlug: string }>;
}

/** One lesson to read, at `/<orgSlug>/training/lessons/<lessonId>`. */
export default async function LessonPage({ params }: LessonProps) {
  if (!(await lessonsOn())) {
    notFound();
  }
  const { lessonId, orgSlug } = await params;
  if (!isUuid(lessonId)) {
    notFound();
  }
  const gate = await openMyScreen(orgSlug, `training/lessons/${lessonId}`);
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadLesson(accessToken, organisation.id, lessonId);
  const lesson = load.ok ? load.value : null;
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title={
          <span className="[overflow-wrap:anywhere]">
            {lesson ? lessonTitle(lesson) : "Lesson"}
          </span>
        }
      >
        {lesson ? (
          <p className="text-muted-foreground text-sm">
            {[
              lesson.department.name,
              lesson.minutes ? `${lesson.minutes} minutes` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        ) : null}
      </MyScreenHeader>
      <nav aria-label="Lessons" className="flex flex-wrap gap-x-6">
        <Link
          className={LINK_CLASS}
          href={`/${organisation.slug}/me/training` as Route}
        >
          My training
        </Link>
        <Link
          className={LINK_CLASS}
          href={`/${organisation.slug}/training/lessons` as Route}
        >
          All lessons
        </Link>
      </nav>
      {lesson ? (
        <Lesson
          account={gate.account}
          lesson={lesson}
          orgSlug={organisation.slug}
        />
      ) : (
        <p className="text-muted-foreground" role="alert">
          {!load.ok && load.reason === "unavailable"
            ? "We could not load this lesson just now. Refresh the page to try again."
            : "This lesson is not there, or it belongs to another department."}
        </p>
      )}
    </OrganisationPage>
  );
}

function Outside({ href, label }: { href: string; label: string }) {
  return (
    <a
      className={LINK_CLASS}
      href={href}
      rel="noopener noreferrer"
      target="_blank"
    >
      {label}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function Lesson({
  account,
  lesson,
  orgSlug,
}: {
  account: string;
  lesson: TrainingLessonDetail;
  orgSlug: string;
}) {
  return (
    <>
      {lesson.recording_url || lesson.link_url ? (
        <div className="flex flex-wrap gap-x-6">
          {lesson.recording_url ? (
            <Outside href={lesson.recording_url} label="Watch the recording" />
          ) : null}
          {lesson.link_url ? (
            <Outside href={lesson.link_url} label="Read more" />
          ) : null}
        </div>
      ) : null}
      {lesson.body ? (
        <LessonText body={lesson.body} />
      ) : (
        <p className="text-muted-foreground">This lesson has no text yet.</p>
      )}
      {lesson.questions.length > 0 ? (
        <section aria-labelledby="check-heading" className="space-y-4">
          <h2 className="text-lg font-semibold" id="check-heading">
            Quick check
          </h2>
          <p className="text-muted-foreground max-w-prose text-sm">
            {lesson.can_answer
              ? "Your trainers, your managers and supervisors, and HR see how many you had right and how often you tried, never which."
              : "Only people of this department answer the questions."}
            {lesson.my_check
              ? ` Last time: ${checkWords(lesson.my_check)}.`
              : ""}
          </p>
          {/* New questions start empty: an old choice may mean something else. */}
          <LessonCheck
            key={lesson.questions_version}
            lesson={lesson}
            orgSlug={orgSlug}
          />
        </section>
      ) : null}
      {lesson.can_set ? (
        <LessonTextForm account={account} lesson={lesson} orgSlug={orgSlug} />
      ) : null}
    </>
  );
}
