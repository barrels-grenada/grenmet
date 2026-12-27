"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  RadioGroup,
  RadioGroupItem,
} from "@barrelsgd/ui/components/ui/radio-group";
import { cn } from "@barrelsgd/ui/lib/utils";
import { Check, X } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { useEffect, useReducer, useRef } from "react";
import type { Course, Lesson, Question } from "@/content/types";
import type { LessonAction, LessonRun } from "@/lib/lesson-run";
import { FIRST_STEP, lessonRun } from "@/lib/lesson-run";
import {
  percentOf,
  readProgress,
  saveProgress,
  withResult,
} from "@/lib/progress";

interface LessonPlayerProps {
  readonly coursePath: Route;
  readonly lesson: Lesson;
  readonly next: { readonly href: Route; readonly title: string } | null;
  readonly progressKey: string;
  readonly words: Course["words"];
}

const PANEL = "ui-card mt-8 p-5 sm:p-8";
const TITLE =
  "text-xl font-extrabold tracking-tight text-balance outline-none sm:text-2xl";
const ACTIONS = "mt-8 flex flex-wrap gap-3";
const PILL = "h-auto rounded-full whitespace-normal";

function resultLine(correct: number, total: number): string {
  if (correct === total) {
    return "Every answer was right.";
  }
  if (correct === 0) {
    return "None yet. Read the ideas again, then take another run.";
  }
  return "Go again when you are ready to get them all. Your best result is kept.";
}

function optionTone(
  run: LessonRun,
  question: Question,
  optionId: string
): string {
  if (!run.checked) {
    return "hover:bg-muted has-data-checked:border-primary has-data-checked:bg-muted cursor-pointer";
  }
  if (optionId === question.correctOptionId) {
    return "border-success";
  }
  return optionId === run.selected
    ? "border-destructive"
    : "text-muted-foreground";
}

function Practice({
  dispatch,
  heading,
  lesson,
  run,
}: {
  dispatch: (action: LessonAction) => void;
  heading: ReactNode;
  lesson: Lesson;
  run: LessonRun;
}) {
  const question = lesson.questions[run.questionIndex];
  if (!question) {
    return null;
  }
  const right = run.selected === question.correctOptionId;
  const last = run.questionIndex === lesson.questions.length - 1;
  return (
    <>
      <p className="text-muted-foreground text-sm">
        {`Question ${run.questionIndex + 1} of ${lesson.questions.length}`}
      </p>
      {heading}
      <RadioGroup
        aria-labelledby="lesson-step"
        className="mt-6 gap-3"
        disabled={run.checked}
        key={question.id}
        onValueChange={(optionId) =>
          dispatch({ type: "select", optionId: String(optionId) })
        }
        value={run.selected}
      >
        {question.options.map((option) => (
          <label
            className={cn(
              "border-border flex min-h-14 items-center gap-3 rounded-xl border-2 px-4 py-3 font-medium",
              optionTone(run, question, option.id)
            )}
            key={option.id}
          >
            <RadioGroupItem value={option.id} />
            <span className="min-w-0 flex-1 wrap-anywhere">{option.label}</span>
            {run.checked && option.id === question.correctOptionId ? (
              <span className="text-foreground inline-flex items-center gap-1 text-sm">
                <Check aria-hidden="true" className="text-success size-4" />
                Right answer
              </span>
            ) : null}
            {run.checked && !right && option.id === run.selected ? (
              <span className="text-foreground inline-flex items-center gap-1 text-sm">
                <X aria-hidden="true" className="text-destructive size-4" />
                Your answer
              </span>
            ) : null}
          </label>
        ))}
      </RadioGroup>
      <div aria-live="polite">
        {run.checked ? (
          <div
            className={cn(
              "mt-6 border-l-4 pl-4",
              right ? "border-success" : "border-destructive"
            )}
          >
            <p className="font-bold">{right ? "That's right." : "Not yet."}</p>
            {right ? null : <p className="mt-1">{question.hint}</p>}
            <p className="text-muted-foreground mt-1">{question.explanation}</p>
          </div>
        ) : null}
      </div>
      <div className={ACTIONS}>
        {run.checked ? (
          <Button
            className={PILL}
            onClick={() => dispatch({ type: "next" })}
            size="touch"
          >
            {last ? "See your result" : "Next question"}
          </Button>
        ) : (
          <Button
            className={PILL}
            disabled={run.selected === null}
            onClick={() => dispatch({ type: "check" })}
            size="touch"
          >
            Check answer
          </Button>
        )}
      </div>
    </>
  );
}

export function LessonPlayer({
  coursePath,
  lesson,
  next,
  progressKey,
  words,
}: LessonPlayerProps) {
  const [run, dispatch] = useReducer(lessonRun(lesson.questions), FIRST_STEP);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const position = `${run.step}-${run.questionIndex}`;
  const shown = useRef(position);

  // The old step's button is gone, so the next step's heading takes focus.
  useEffect(() => {
    if (shown.current !== position) {
      shown.current = position;
      headingRef.current?.focus();
    }
  }, [position]);

  useEffect(() => {
    if (run.step === "result") {
      const percent = percentOf(run.correct, lesson.questions.length);
      saveProgress(withResult(readProgress(), progressKey, percent));
    }
  }, [run.step, run.correct, lesson.questions.length, progressKey]);

  const heading = (text: string, className?: string) => (
    <h2
      className={cn(TITLE, className)}
      id="lesson-step"
      ref={headingRef}
      tabIndex={-1}
    >
      {text}
    </h2>
  );

  if (run.step === "learn") {
    return (
      <section aria-labelledby="lesson-step" className={PANEL}>
        {heading("Three ideas")}
        <ol className="divide-border mt-3 divide-y">
          {lesson.keyIdeas.map((idea) => (
            <li className="py-4" key={idea.title}>
              <h3 className="font-bold">{idea.title}</h3>
              <p className="text-muted-foreground mt-1">{idea.body}</p>
            </li>
          ))}
        </ol>
        <div className="mt-4">
          <Button
            className={PILL}
            onClick={() => dispatch({ type: "show", step: "example" })}
            size="touch"
          >
            {words.openExample}
          </Button>
        </div>
      </section>
    );
  }

  if (run.step === "example") {
    return (
      <section aria-labelledby="lesson-step" className={PANEL}>
        <p className="text-muted-foreground text-sm">{words.example}</p>
        {heading(lesson.example.prompt, "mt-1")}
        <ol className="marker:text-muted-foreground mt-5 grid list-decimal gap-3 pl-6">
          {lesson.example.steps.map((step) => (
            <li className="pl-1" key={step}>
              {step}
            </li>
          ))}
        </ol>
        <div className="bg-muted mt-6 rounded-xl p-4">
          <p className="text-muted-foreground text-sm">{words.answer}</p>
          <p className="mt-1 font-bold">{lesson.example.answer}</p>
        </div>
        <div className={ACTIONS}>
          <Button
            className={PILL}
            onClick={() => dispatch({ type: "practise" })}
            size="touch"
          >
            {words.practice}
          </Button>
          <Button
            className={PILL}
            onClick={() => dispatch({ type: "show", step: "learn" })}
            size="touch"
            variant="outline"
          >
            Back to the ideas
          </Button>
        </div>
      </section>
    );
  }

  if (run.step === "practice") {
    return (
      <section aria-labelledby="lesson-step" className={PANEL}>
        <Practice
          dispatch={dispatch}
          heading={heading(
            lesson.questions[run.questionIndex]?.prompt ?? "",
            "mt-1"
          )}
          lesson={lesson}
          run={run}
        />
      </section>
    );
  }

  return (
    <section aria-labelledby="lesson-step" className={PANEL}>
      {heading(`${run.correct} out of ${lesson.questions.length}`)}
      <p className="text-muted-foreground mt-2">
        {resultLine(run.correct, lesson.questions.length)}
      </p>
      <div className={ACTIONS}>
        <Button asChild className={PILL} size="touch">
          <Link href={next?.href ?? coursePath}>
            {next ? `Next: ${next.title}` : "Back to all lessons"}
          </Link>
        </Button>
        <Button
          className={PILL}
          onClick={() => dispatch({ type: "show", step: "learn" })}
          size="touch"
          variant="outline"
        >
          Go again
        </Button>
      </div>
    </section>
  );
}
