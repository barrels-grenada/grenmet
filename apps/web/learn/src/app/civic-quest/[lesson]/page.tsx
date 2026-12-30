import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LessonPage } from "@/components/lesson-page";
import { civicQuest, findLesson, lessonPath } from "@/content/courses";

interface PageProps {
  readonly params: Promise<{ lesson: string }>;
}

export const dynamicParams = false;

export function generateStaticParams() {
  return civicQuest.lessons.map(({ slug }) => ({ lesson: slug }));
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const lesson = findLesson(civicQuest, (await params).lesson);
  return lesson
    ? {
        title: `${lesson.shortTitle}, ${civicQuest.name}`,
        description: lesson.description,
        alternates: { canonical: lessonPath(civicQuest, lesson) },
      }
    : {};
}

export default async function CivicQuestLessonPage({ params }: PageProps) {
  const lesson = findLesson(civicQuest, (await params).lesson);
  if (!lesson) {
    notFound();
  }
  return <LessonPage course={civicQuest} lesson={lesson} />;
}
