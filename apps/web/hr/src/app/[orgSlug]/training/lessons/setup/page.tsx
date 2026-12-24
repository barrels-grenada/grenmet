import type {
  TrainingCoursePublic,
  TrainingLessonPublic,
} from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { CourseFileForm } from "@/components/course-file-form";
import { EndCourseItem, LessonForm, PathForm } from "@/components/course-forms";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { TrainingTabs } from "@/components/training-tabs";
import { loadCourse } from "@/lib/hr-lessons";
import { lessonTitle } from "@/lib/lesson-level";
import { lessonsOn } from "@/lib/lessons-switch";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith } from "@/lib/page-query";

export const metadata: Metadata = {
  title: "Set up lessons",
};

export const dynamic = "force-dynamic";

const LINK_CLASS =
  "inline-flex min-h-11 cursor-pointer items-center text-sm font-medium underline underline-offset-4";

interface SetupProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ department?: QueryValue }>;
}

/** The lessons and paths of one department, at `/<orgSlug>/training/lessons/setup`. */
export default async function LessonSetupPage({
  params,
  searchParams,
}: SetupProps) {
  if (!(await lessonsOn())) {
    notFound();
  }
  const { orgSlug } = await params;
  const wanted = (first((await searchParams).department) ?? "").slice(0, 100);
  const gate = await openMyScreen(orgSlug, "training/lessons/setup");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadCourse(accessToken, organisation.id, wanted);
  const course = load.ok ? load.value : null;
  const path = `/${organisation.slug}/training/lessons`;

  return (
    <OrganisationPage>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Set up lessons"
      >
        <p className="text-muted-foreground text-sm">
          {course?.department ? `${course.department.name}. ` : ""}A lesson is
          one thing a colleague teaches. A path is the list of lessons that some
          people need.
        </p>
      </MyScreenHeader>
      <TrainingTabs current="lessons" lessons orgSlug={organisation.slug} />
      <Link
        className={LINK_CLASS}
        href={hrefWith(path, { department: course?.department?.id })}
      >
        Back to who came how far
      </Link>
      {load.ok || load.reason === "not-granted" ? null : (
        <p className="text-muted-foreground" role="alert">
          We could not load the lessons just now. Refresh the page to try again.
        </p>
      )}
      {(load.ok && !(course?.can_set || course?.can_remove)) ||
      (!load.ok && load.reason === "not-granted") ? (
        <p className="text-muted-foreground" role="alert">
          You cannot change the lessons of this department.
        </p>
      ) : null}
      {course?.department && (course.can_set || course.can_remove) ? (
        <>
          <Departments course={course} path={path} />
          <Course
            course={course}
            departmentId={course.department.id}
            orgSlug={organisation.slug}
          />
        </>
      ) : null}
    </OrganisationPage>
  );
}

function Departments({
  course,
  path,
}: {
  course: TrainingCoursePublic;
  path: string;
}) {
  const others = course.departments.filter(
    (department) => department.id !== course.department?.id
  );
  if (others.length === 0) {
    return null;
  }
  return (
    <details>
      <summary className={LINK_CLASS}>Other departments</summary>
      <ul>
        {others.map((department) => (
          <li key={department.id}>
            <Link
              className={LINK_CLASS}
              href={hrefWith(`${path}/setup`, { department: department.id })}
            >
              {department.name}
            </Link>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Item({
  children,
  detail,
  title,
}: {
  children: ReactNode;
  detail: string;
  title: string;
}) {
  return (
    <li className="px-4 py-3 text-sm">
      <p className="font-medium break-words">{title}</p>
      {detail ? <p className="text-muted-foreground">{detail}</p> : null}
      <div className="flex flex-wrap items-start gap-x-6">{children}</div>
    </li>
  );
}

function More({ children, label }: { children: ReactNode; label: string }) {
  return (
    <details>
      <summary className={LINK_CLASS}>{label}</summary>
      {children}
    </details>
  );
}

function Course({
  course,
  departmentId,
  orgSlug,
}: {
  course: TrainingCoursePublic;
  departmentId: string;
  orgSlug: string;
}) {
  const place = { departmentId, orgSlug };
  const numbers = new Map(course.lessons.map((item) => [item.id, item.number]));
  const last = course.lessons.at(-1)?.number ?? 0;
  return (
    <>
      <section aria-labelledby="lessons-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="lessons-heading">
          Lessons
        </h2>
        {course.lessons.length === 0 ? (
          <p className="text-muted-foreground text-sm">No lessons yet.</p>
        ) : (
          <ul className="divide-border divide-y rounded-lg border">
            {course.lessons.map((lesson) => (
              <Item
                detail={lessonWords(lesson)}
                key={lesson.id}
                title={lessonTitle(lesson)}
              >
                <Link
                  className={LINK_CLASS}
                  href={`/${orgSlug}/training/lessons/${lesson.id}` as Route}
                >
                  {course.can_set ? "Read or write the text" : "Read"}
                </Link>
                {course.can_set ? (
                  <More label="Change">
                    <LessonForm lesson={lesson} place={place} />
                  </More>
                ) : null}
                {course.can_remove ? (
                  <More label="End">
                    <EndCourseItem
                      itemId={lesson.id}
                      name={lesson.title}
                      place={place}
                    />
                  </More>
                ) : null}
              </Item>
            ))}
          </ul>
        )}
        {course.can_set ? (
          <More label="Add a lesson">
            <LessonForm nextNumber={last + 1} place={place} />
          </More>
        ) : null}
        {course.can_set ? (
          <More label="Load lessons and questions from a file">
            <CourseFileForm departmentId={departmentId} orgSlug={orgSlug} />
          </More>
        ) : null}
      </section>
      <section aria-labelledby="paths-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="paths-heading">
          Paths
        </h2>
        {course.paths.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No paths yet. Nobody has lessons before they are on a path.
          </p>
        ) : (
          <ul className="divide-border divide-y rounded-lg border">
            {course.paths.map((path) => (
              <Item
                detail={`${path.everyone ? "Everybody" : peopleWords(path.member_ids.length)} · ${
                  path.lesson_ids.length > 0
                    ? `lessons ${path.lesson_ids.map((id) => numbers.get(id)).join(", ")}`
                    : "no lessons yet"
                }`}
                key={path.id}
                title={path.name}
              >
                {course.can_set ? (
                  <More label="Change">
                    <PathForm course={course} path={path} place={place} />
                  </More>
                ) : null}
                {course.can_remove ? (
                  <More label="End">
                    <EndCourseItem
                      itemId={path.id}
                      name={path.name}
                      place={place}
                    />
                  </More>
                ) : null}
              </Item>
            ))}
          </ul>
        )}
        {course.can_set ? (
          <More label="Add a path">
            <PathForm course={course} place={place} />
          </More>
        ) : null}
      </section>
    </>
  );
}

function lessonWords(lesson: TrainingLessonPublic): string {
  return [
    lesson.minutes ? `${lesson.minutes} minutes` : null,
    lesson.has_text ? "with text" : "no text yet",
    lesson.recording_url ? "with a recording" : null,
    lesson.question_count > 0 ? `${lesson.question_count} questions` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function peopleWords(count: number): string {
  return count === 1 ? "1 person" : `${count} people`;
}
