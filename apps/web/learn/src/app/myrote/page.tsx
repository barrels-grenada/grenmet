import type { Metadata } from "next";
import Link from "next/link";
import { LearnShell } from "@/components/learn-shell";
import { LessonStatus } from "@/components/lesson-status";
import { MyroteNote } from "@/components/myrote-note";
import { PhrasePractice } from "@/components/phrase-practice";
import { Phrasebook } from "@/components/phrasebook";
import {
  creoleLessonPath,
  creoleLessons,
  MYROTE_CHANNEL_URL,
} from "@/content/myrote";
import styles from "./myrote.module.css";

export const metadata: Metadata = {
  title: "MYROTE, Grenadian Creole",
  description:
    "Start learning Grenadian Creole with MYROTE: five short lessons, a phrasebook and phrases to practise.",
  alternates: { canonical: "/myrote" },
};

const [firstLesson] = creoleLessons;

export default function MyrotePage() {
  return (
    <LearnShell
      className={styles.myrote}
      note={<MyroteNote />}
      returnPath="/myrote"
    >
      <div className={`${styles.hero} rounded-3xl p-6 sm:p-12`}>
        <p className={`${styles.heroText} text-sm font-semibold`}>MYROTE</p>
        <h1 className="mt-3 max-w-2xl text-4xl font-extrabold tracking-tight text-balance sm:text-6xl">
          Bring the tongue back into the room
        </h1>
        <p className={`${styles.heroText} mt-5 max-w-xl text-lg text-pretty`}>
          Learn, use and share Grenadian Creole, starting with a short course
          drawn from the voices in the MYROTE 473 videos.
        </p>
        {firstLesson ? (
          <Link
            className={`${styles.heroAction} ui-press mt-8 inline-flex min-h-12 items-center rounded-full px-6 font-semibold`}
            href={creoleLessonPath(firstLesson)}
          >
            Start with a hello
          </Link>
        ) : null}
      </div>

      <section aria-labelledby="course-heading" className="mt-12">
        <h2
          className="text-2xl font-extrabold tracking-tight"
          id="course-heading"
        >
          Everyday Grenadian Creole
        </h2>
        <p className="text-muted-foreground mt-2 max-w-xl">
          Listen first. Say it back. Mark a lesson done when it feels useful,
          not when it feels perfect.
        </p>
        <ol className="divide-border border-border mt-5 divide-y border-y">
          {creoleLessons.map((lesson) => (
            <li key={lesson.slug}>
              <Link
                className="hover:bg-muted focus-visible:ring-ring flex gap-4 rounded-lg px-2 py-4 focus-visible:ring-2 focus-visible:outline-none sm:px-4"
                href={creoleLessonPath(lesson)}
              >
                <span
                  aria-hidden="true"
                  className="text-muted-foreground w-5 tabular-nums"
                >
                  {lesson.number}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-bold">{lesson.title}</span>
                  <span className="text-muted-foreground mt-0.5 block text-sm">
                    {lesson.description}
                  </span>
                </span>
                <span className="text-muted-foreground shrink-0 text-sm">
                  <LessonStatus
                    minutes={lesson.minutes}
                    progressKey={`myrote/${lesson.slug}`}
                  />
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <PhrasePractice />
      <Phrasebook />

      <section aria-labelledby="share-heading" className="mt-14 max-w-2xl">
        <h2
          className="text-2xl font-extrabold tracking-tight"
          id="share-heading"
        >
          What did your family used to say?
        </h2>
        <p className="text-muted-foreground mt-2">
          This is a starting point, not a final dictionary. Share a saying, a
          story or a correction with MYROTE on{" "}
          <a
            className="text-foreground font-medium underline underline-offset-4"
            href={MYROTE_CHANNEL_URL}
            rel="noreferrer"
            target="_blank"
          >
            the MYROTE 473 channel on YouTube
          </a>
          .
        </p>
      </section>
    </LearnShell>
  );
}
