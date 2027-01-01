import Link from "next/link";
import type { ReactNode } from "react";
import { CourseStart } from "@/components/course-start";
import { ExamNote, LearnShell } from "@/components/learn-shell";
import { LessonStatus } from "@/components/lesson-status";
import { coursePath, lessonPath } from "@/content/courses";
import type { Course } from "@/content/types";

export function CoursePage({
  course,
  extra,
}: {
  course: Course;
  /** Something the course has besides its lessons, such as a game. */
  extra?: ReactNode;
}) {
  return (
    <LearnShell note={<ExamNote />} returnPath={coursePath(course)}>
      <div className="max-w-2xl">
        <p className="text-muted-foreground text-sm font-semibold">
          {course.subject}
        </p>
        <h1 className="mt-2 text-4xl font-extrabold tracking-tight text-balance sm:text-5xl">
          {course.name}
        </h1>
        <p className="text-muted-foreground mt-4 text-lg text-pretty">
          {course.lead}
        </p>
        {course.notice ? (
          <p className="bg-muted mt-6 rounded-xl p-4 text-sm">
            {course.notice}
          </p>
        ) : null}
        <div className="mt-6">
          <CourseStart
            steps={course.lessons.map((lesson) => ({
              href: lessonPath(course, lesson),
              key: `${course.id}/${lesson.slug}`,
              title: lesson.shortTitle,
            }))}
          />
        </div>
      </div>
      {extra}
      <section aria-labelledby="lessons-heading" className="mt-12">
        <h2
          className="text-2xl font-extrabold tracking-tight"
          id="lessons-heading"
        >
          {`All ${course.lessons.length} ${course.words.unit.toLowerCase()}s`}
        </h2>
        <ol className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {course.lessons.map((lesson) => (
            <li className="flex" key={lesson.slug}>
              <Link
                className="ui-card ui-press hover:bg-muted focus-visible:ring-ring flex w-full flex-col p-5 focus-visible:ring-2 focus-visible:outline-none"
                href={lessonPath(course, lesson)}
              >
                <span className="text-muted-foreground flex justify-between gap-3 text-sm">
                  <span>{`${course.words.unit} ${lesson.number}`}</span>
                  <LessonStatus
                    minutes={lesson.minutes}
                    progressKey={`${course.id}/${lesson.slug}`}
                  />
                </span>
                <span className="mt-3 text-lg font-bold">
                  {lesson.shortTitle}
                </span>
                <span className="text-muted-foreground mt-1.5 text-sm">
                  {lesson.description}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </section>
    </LearnShell>
  );
}
