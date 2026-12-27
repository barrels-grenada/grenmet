"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useState } from "react";
import { creoleLessons } from "@/content/myrote";

const phrases = creoleLessons.map((lesson) => lesson.phrase);

/** Recall practice: read the phrase, say it, then check the meaning. */
export function PhrasePractice() {
  const [index, setIndex] = useState(0);
  const [shown, setShown] = useState(false);
  const phrase = phrases[index % phrases.length];
  if (!phrase) {
    return null;
  }
  return (
    <section aria-labelledby="practice-heading" className="mt-14">
      <h2
        className="text-2xl font-extrabold tracking-tight"
        id="practice-heading"
      >
        Say it before you look
      </h2>
      <div className="ui-card mt-5 max-w-2xl p-6 sm:p-8">
        <p className="text-muted-foreground text-sm">
          {`Phrase ${(index % phrases.length) + 1} of ${phrases.length}`}
        </p>
        <div aria-live="polite">
          <p className="mt-2 text-3xl font-extrabold tracking-tight" lang="acf">
            {phrase.creole}
          </p>
          <p className="text-muted-foreground mt-2 min-h-7 text-lg">
            {shown ? phrase.english : null}
          </p>
        </div>
        <div className="mt-5 flex flex-wrap gap-3">
          <Button
            className="rounded-full"
            onClick={() => setShown((value) => !value)}
            size="touch"
          >
            {shown ? "Hide the meaning" : "Show the meaning"}
          </Button>
          <Button
            className="rounded-full"
            onClick={() => {
              setIndex((value) => value + 1);
              setShown(false);
            }}
            size="touch"
            variant="outline"
          >
            Next phrase
          </Button>
        </div>
      </div>
    </section>
  );
}
