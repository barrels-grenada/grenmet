import type { Metadata, Route } from "next";
import Link from "next/link";
import { ExamNote, LearnShell } from "@/components/learn-shell";
import { CourseStatus } from "@/components/lesson-status";
import { coursePath, examCourses } from "@/content/courses";
import { creoleLessons } from "@/content/myrote";

export const metadata: Metadata = { alternates: { canonical: "/" } };

const courses: readonly {
  href: Route;
  keys: readonly string[];
  label: string;
  name: string;
  subject: string;
  summary: string;
}[] = [
  ...examCourses.map((course) => ({
    href: coursePath(course),
    keys: course.lessons.map((lesson) => `${course.id}/${lesson.slug}`),
    label: `${course.words.unit.toLowerCase()}s`,
    name: course.name,
    subject: course.subject,
    summary: course.summary,
  })),
  {
    href: "/myrote",
    keys: creoleLessons.map((lesson) => `myrote/${lesson.slug}`),
    label: "lessons",
    name: "MYROTE",
    subject: "Grenadian Creole",
    summary:
      "Five first lessons in everyday Grenadian Creole, with a phrasebook to search and phrases to practise.",
  },
];

export default function HomePage() {
  return (
    <LearnShell note={<ExamNote />}>
      <div className="max-w-2xl">
        <h1 className="text-4xl font-extrabold tracking-tight text-balance sm:text-5xl">
          Short lessons, made in Grenada
        </h1>
        <p className="text-muted-foreground mt-4 text-lg text-pretty">
          Read an idea, see it used, then try it yourself. Most lessons take
          about a quarter of an hour.
        </p>
      </div>
      <h2 className="sr-only">Courses</h2>
      <ul className="mt-10 grid gap-4 md:grid-cols-2">
        {courses.map((course) => (
          <li className="flex" key={course.href}>
            <Link
              className="ui-card ui-press hover:bg-muted focus-visible:ring-ring flex w-full flex-col p-6 focus-visible:ring-2 focus-visible:outline-none"
              href={course.href}
            >
              <span className="text-muted-foreground text-sm">
                {course.subject}
              </span>
              <span className="mt-1 text-xl font-extrabold tracking-tight">
                {course.name}
              </span>
              <span className="text-muted-foreground mt-2 flex-1">
                {course.summary}
              </span>
              <span className="mt-5 text-sm font-semibold">
                <CourseStatus label={course.label} progressKeys={course.keys} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </LearnShell>
  );
}
