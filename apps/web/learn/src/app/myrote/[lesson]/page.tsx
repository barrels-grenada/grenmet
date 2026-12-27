import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LearnShell } from "@/components/learn-shell";
import { MarkDone } from "@/components/mark-done";
import { MyroteNote } from "@/components/myrote-note";
import { creoleLessonPath, creoleLessons, videoUrl } from "@/content/myrote";
import styles from "../myrote.module.css";

interface PageProps {
  readonly params: Promise<{ lesson: string }>;
}

export const dynamicParams = false;

const find = (slug: string) =>
  creoleLessons.find((lesson) => lesson.slug === slug);

export function generateStaticParams() {
  return creoleLessons.map(({ slug }) => ({ lesson: slug }));
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const lesson = find((await params).lesson);
  return lesson
    ? {
        title: `${lesson.title}, MYROTE`,
        description: lesson.description,
        alternates: { canonical: creoleLessonPath(lesson) },
      }
    : {};
}

export default async function CreoleLessonPage({ params }: PageProps) {
  const lesson = find((await params).lesson);
  if (!lesson) {
    notFound();
  }
  const next = creoleLessons[lesson.number];
  return (
    <LearnShell
      className={styles.myrote}
      note={<MyroteNote />}
      returnPath={creoleLessonPath(lesson)}
    >
      <article className="mx-auto max-w-2xl">
        <Link
          className="ui-tap text-muted-foreground hover:text-foreground focus-visible:ring-ring rounded-sm text-sm font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none"
          href="/myrote"
        >
          MYROTE
        </Link>
        <p className="text-muted-foreground mt-6 text-sm">
          {`Lesson ${lesson.number} · ${lesson.theme} · ${lesson.minutes} min`}
        </p>
        <h1 className="mt-2 text-3xl font-extrabold tracking-tight text-balance sm:text-4xl">
          {lesson.title}
        </h1>
        <p className="text-muted-foreground mt-3 text-pretty">
          {lesson.description}
        </p>
        <div className={`${styles.hero} mt-8 rounded-2xl p-6 sm:p-8`}>
          <h2 className={`${styles.heroText} text-sm font-semibold`}>
            Say this
          </h2>
          <p className="mt-2 text-3xl font-extrabold tracking-tight" lang="acf">
            {lesson.phrase.creole}
          </p>
          <p className="mt-1 text-lg">{lesson.phrase.english}</p>
          <p className={`${styles.heroText} mt-4 text-sm`}>
            {lesson.phrase.note}
          </p>
        </div>
        <h2 className="mt-8 text-xl font-extrabold tracking-tight">
          Take with you
        </h2>
        <ul className="marker:text-muted-foreground mt-3 grid list-disc gap-2 pl-5">
          {lesson.takeaways.map((takeaway) => (
            <li key={takeaway}>{takeaway}</li>
          ))}
        </ul>
        <div className="mt-8 flex flex-wrap gap-3">
          <MarkDone progressKey={`myrote/${lesson.slug}`} />
          <Button
            asChild
            className="rounded-full"
            size="touch"
            variant="outline"
          >
            <a href={videoUrl(lesson)} rel="noreferrer" target="_blank">
              Watch the video on YouTube
            </a>
          </Button>
        </div>
        {next ? (
          <p className="mt-8">
            Next:{" "}
            <Link
              className="font-semibold underline underline-offset-4"
              href={creoleLessonPath(next)}
            >
              {next.title}
            </Link>
          </p>
        ) : null}
      </article>
    </LearnShell>
  );
}
