import Link from "next/link";
import { ExamNote, LearnShell } from "@/components/learn-shell";
import { LessonPlayer } from "@/components/lesson-player";
import { coursePath, lessonPath, nextLesson } from "@/content/courses";
import type { Course, Lesson } from "@/content/types";

export function LessonPage({
  course,
  lesson,
}: {
  course: Course;
  lesson: Lesson;
}) {
  const next = nextLesson(course, lesson.slug);
  return (
    <LearnShell
      note={
        <>
          {course.notice ? <p>{course.notice}</p> : null}
          <ExamNote />
        </>
      }
      returnPath={lessonPath(course, lesson)}
    >
      <div className="mx-auto max-w-3xl">
        <Link
          className="ui-tap text-muted-foreground hover:text-foreground focus-visible:ring-ring rounded-sm text-sm font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none"
          href={coursePath(course)}
        >
          {course.name}
        </Link>
        <p className="text-muted-foreground mt-6 text-sm">
          {`${course.words.unit} ${lesson.number} · ${lesson.strand} · ${lesson.minutes} min`}
        </p>
        <h1 className="mt-2 text-3xl font-extrabold tracking-tight text-balance sm:text-4xl">
          {lesson.title}
        </h1>
        <p className="text-muted-foreground mt-3 text-pretty">
          {lesson.objective}
        </p>
        <LessonPlayer
          coursePath={coursePath(course)}
          key={lesson.slug}
          lesson={lesson}
          next={
            next
              ? { href: lessonPath(course, next), title: next.shortTitle }
              : null
          }
          progressKey={`${course.id}/${lesson.slug}`}
          words={course.words}
        />
        <section aria-labelledby="topics-heading" className="mt-10">
          <h2 className="text-sm font-semibold" id="topics-heading">
            Topics to revise with this lesson
          </h2>
          <p className="text-muted-foreground mt-1 text-sm">
            {lesson.topics.join(", ")}
          </p>
        </section>
      </div>
    </LearnShell>
  );
}
