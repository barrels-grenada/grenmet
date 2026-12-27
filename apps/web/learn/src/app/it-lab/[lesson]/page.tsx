import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LessonPage } from "@/components/lesson-page";
import { findLesson, itLab, lessonPath } from "@/content/courses";

interface PageProps {
  readonly params: Promise<{ lesson: string }>;
}

export const dynamicParams = false;

export function generateStaticParams() {
  return itLab.lessons.map(({ slug }) => ({ lesson: slug }));
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const lesson = findLesson(itLab, (await params).lesson);
  return lesson
    ? {
        title: `${lesson.shortTitle}, ${itLab.name}`,
        description: lesson.description,
        alternates: { canonical: lessonPath(itLab, lesson) },
      }
    : {};
}

export default async function ItLabLessonPage({ params }: PageProps) {
  const lesson = findLesson(itLab, (await params).lesson);
  if (!lesson) {
    notFound();
  }
  return <LessonPage course={itLab} lesson={lesson} />;
}
