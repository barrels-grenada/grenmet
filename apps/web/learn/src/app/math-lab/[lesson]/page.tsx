import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LessonPage } from "@/components/lesson-page";
import { findLesson, lessonPath, mathLab } from "@/content/courses";

interface PageProps {
  readonly params: Promise<{ lesson: string }>;
}

export const dynamicParams = false;

export function generateStaticParams() {
  return mathLab.lessons.map(({ slug }) => ({ lesson: slug }));
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const lesson = findLesson(mathLab, (await params).lesson);
  return lesson
    ? {
        title: `${lesson.shortTitle}, ${mathLab.name}`,
        description: lesson.description,
        alternates: { canonical: lessonPath(mathLab, lesson) },
      }
    : {};
}

export default async function MathLabLessonPage({ params }: PageProps) {
  const lesson = findLesson(mathLab, (await params).lesson);
  if (!lesson) {
    notFound();
  }
  return <LessonPage course={mathLab} lesson={lesson} />;
}
