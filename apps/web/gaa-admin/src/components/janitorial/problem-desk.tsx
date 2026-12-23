"use client";

import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@barrelsgd/ui/components/ui/field";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { cn } from "@barrelsgd/ui/lib/utils";
import { useMutation } from "@tanstack/react-query";
import { ArrowLeft, Camera, CircleCheck } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { FormEvent, RefObject } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { PanelEmpty } from "@/app/(admin)/_components/panel";
import type { ProblemStatus, ProblemView } from "@/lib/janitorial/problems";
import {
  PROBLEM_LABELS,
  photoCount,
  problemCount,
  problemsHref,
  problemTime,
} from "@/lib/janitorial/problems";
import { errorMessage, resolveProblem } from "./api";
import { ProblemPhoto } from "./problem-photo";

const NOTE_LIMIT = 500;

function emptyText(status: ProblemStatus, page: number): string {
  if (status === "open") {
    return "No new problems. Reports from cleaners and from the printed labels appear here.";
  }
  return page > 1 ? "No older problems." : "No sorted problems yet.";
}

/**
 * Reports on the left, the chosen one on the right; on a phone one at a time.
 * The chosen report is in the URL, so it can be shared and survives a reload.
 */
export function ProblemDesk({
  now,
  page,
  problems,
  selectedId,
  status,
}: {
  /** Server time of this list, so both sides write the same "Yesterday". */
  now: string;
  page: number;
  problems: ProblemView[];
  selectedId: string | null;
  status: ProblemStatus;
}) {
  const router = useRouter();
  // Kept per report, so looking at another one does not lose what was typed.
  const [notes, setNotes] = useState<Record<string, string>>({});
  // The report just sorted: it leaves the "New" list, its answer stays open.
  const [sorted, setSorted] = useState<ProblemView | null>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const opened = useRef(selectedId);

  const listed =
    status === "open"
      ? problems.filter((problem) => problem.id !== sorted?.id)
      : problems;
  const selected =
    sorted?.id === selectedId
      ? sorted
      : (problems.find((problem) => problem.id === selectedId) ?? null);

  useEffect(() => {
    if (opened.current === selectedId) return;
    opened.current = selectedId;
    (detailHeading.current ?? listHeading.current)?.focus();
  }, [selectedId]);

  function onSorted(problem: ProblemView) {
    setSorted(problem);
    detailHeading.current?.focus();
    toast.success("Problem sorted");
    router.refresh();
  }

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <section
        aria-labelledby="problem-list"
        className={cn("space-y-3", selectedId && "hidden lg:block")}
      >
        <h2
          className="text-lg font-semibold outline-none"
          id="problem-list"
          ref={listHeading}
          tabIndex={-1}
        >
          {status === "open" ? "New" : "Sorted"}
          {status === "open" && listed.length > 0
            ? `, ${problemCount(listed.length)}`
            : ""}
        </h2>
        {listed.length === 0 ? (
          <PanelEmpty>{emptyText(status, page)}</PanelEmpty>
        ) : (
          <ul className="divide-border divide-y border-y">
            {listed.map((problem) => (
              <li key={problem.id}>
                <ProblemRow
                  current={problem.id === selectedId}
                  href={problemsHref({ page, problem: problem.id, status })}
                  now={now}
                  problem={problem}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      {selectedId ? (
        <section
          aria-labelledby="problem-detail"
          // Stays beside a long list, and scrolls by itself when it is taller
          // than the window, so the button is always within reach.
          className="space-y-5 lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto lg:p-1"
        >
          <Button
            className="-ml-4 gap-1.5 lg:hidden"
            render={<Link href={problemsHref({ page, status })} />}
            size="touch"
            variant="ghost"
          >
            <ArrowLeft data-icon="inline-start" />
            Problems
          </Button>
          {selected ? (
            <ProblemDetail
              heading={detailHeading}
              key={selected.id}
              note={notes[selected.id] ?? ""}
              now={now}
              onNote={(note) => setNotes({ ...notes, [selected.id]: note })}
              onSorted={onSorted}
              problem={selected}
            />
          ) : (
            <NotListed
              heading={detailHeading}
              id={selectedId}
              status={status}
            />
          )}
        </section>
      ) : (
        <div className="hidden lg:block">
          {listed.length > 0 ? (
            <PanelEmpty>
              Choose a problem to see its photos and to mark it as sorted.
            </PanelEmpty>
          ) : null}
        </div>
      )}
    </div>
  );
}

function ProblemRow({
  current,
  href,
  now,
  problem,
}: {
  current: boolean;
  href: Route;
  now: string;
  problem: ProblemView;
}) {
  const photos = photoCount(problem);
  return (
    <Link
      aria-current={current ? "true" : undefined}
      className="hover:bg-muted focus-visible:ring-ring aria-[current=true]:bg-primary-soft aria-[current=true]:text-primary-soft-foreground flex min-h-14 flex-col gap-0.5 px-3 py-3 outline-none focus-visible:ring-2 focus-visible:ring-inset"
      href={href}
    >
      <span className="text-base font-medium md:text-sm">
        {PROBLEM_LABELS[problem.category]}
      </span>
      <span className="text-sm break-words">
        {problem.areaName}, {problem.buildingName}
      </span>
      <span className="flex items-center gap-1.5 text-sm tabular-nums">
        {problemTime(problem.resolvedAt ?? problem.reportedAt, now)}
        {photos ? (
          <>
            <Camera aria-hidden="true" className="ml-1 size-4" />
            {photos}
          </>
        ) : null}
      </span>
    </Link>
  );
}

function ProblemDetail({
  heading,
  note,
  now,
  onNote,
  onSorted,
  problem,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  note: string;
  now: string;
  onNote: (note: string) => void;
  onSorted: (problem: ProblemView) => void;
  problem: ProblemView;
}) {
  const { photos } = problem;
  return (
    <>
      <header className="space-y-1">
        <Badge
          variant={
            problem.status === "open" ? "light-warning" : "light-success"
          }
        >
          {problem.status === "open" ? "New" : "Sorted"}
        </Badge>
        <h2
          className="text-lg font-semibold break-words outline-none"
          id="problem-detail"
          ref={heading}
          tabIndex={-1}
        >
          {PROBLEM_LABELS[problem.category]}, {problem.areaName}
        </h2>
        <p className="text-muted-foreground text-base break-words md:text-sm">
          {problem.buildingName}. {problemTime(problem.reportedAt, now)},
          reported by {problem.reporter}.
        </p>
      </header>

      {photos.length > 0 ? (
        <ul aria-label="Photos" className="grid gap-3 sm:grid-cols-2">
          {photos.map((photo, index) => (
            <li key={photo.id}>
              <ProblemPhoto
                label={`Photo ${index + 1} of ${photos.length}`}
                photoId={photo.id}
                problemId={problem.id}
              />
            </li>
          ))}
        </ul>
      ) : null}

      <p className="max-w-prose text-base break-words whitespace-pre-line md:text-sm">
        {problem.description}
      </p>

      {problem.status === "open" ? (
        <SortForm
          note={note}
          onNote={onNote}
          onSorted={onSorted}
          problem={problem}
        />
      ) : (
        <SortedAnswer now={now} problem={problem} />
      )}
    </>
  );
}

function SortForm({
  note,
  onNote,
  onSorted,
  problem,
}: {
  note: string;
  onNote: (note: string) => void;
  onSorted: (problem: ProblemView) => void;
  problem: ProblemView;
}) {
  const id = useId();
  const [error, setError] = useState("");
  const save = useMutation({
    mutationFn: () => resolveProblem(problem.id, { note: note.trim() || null }),
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    try {
      const saved = await save.mutateAsync();
      onSorted({ ...problem, ...saved });
    } catch (caught) {
      setError(
        errorMessage(caught, "The problem was not marked as sorted. Try again.")
      );
    }
  }

  return (
    <form className="max-w-prose space-y-4" onSubmit={submit}>
      <Field>
        <FieldLabel htmlFor={`${id}-note`}>Note (optional)</FieldLabel>
        <Textarea
          aria-describedby={`${id}-help`}
          id={`${id}-note`}
          maxLength={NOTE_LIMIT}
          onChange={(event) => onNote(event.target.value)}
          placeholder="e.g. New washer fitted"
          value={note}
        />
        <FieldDescription id={`${id}-help`}>
          A sorted problem cannot be opened again.
        </FieldDescription>
      </Field>
      <FieldError>{error}</FieldError>
      <Button
        className="w-full sm:w-auto"
        disabled={save.isPending}
        size="touch"
        type="submit"
      >
        {save.isPending ? "Saving" : "Mark as sorted"}
      </Button>
    </form>
  );
}

function SortedAnswer({ now, problem }: { now: string; problem: ProblemView }) {
  const reporter = `${problem.reporter.charAt(0).toUpperCase()}${problem.reporter.slice(1)}`;
  return (
    <div className="max-w-prose space-y-4 text-base md:text-sm">
      <div className="space-y-1 rounded-lg border p-4">
        <p className="flex items-center gap-2 font-medium">
          <CircleCheck aria-hidden="true" className="text-success size-5" />
          Sorted
          {problem.resolvedAt
            ? ` ${problemTime(problem.resolvedAt, now)}`
            : null}
        </p>
        {problem.resolutionNote ? (
          <p className="break-words whitespace-pre-line">
            {problem.resolutionNote}
          </p>
        ) : null}
      </div>
      <div>
        <h3 className="font-medium">What happened</h3>
        <ol className="mt-2 space-y-2">
          <li>
            <span className="tabular-nums">
              {problemTime(problem.reportedAt, now)}
            </span>
            : {reporter} reported it
          </li>
          {problem.resolvedAt ? (
            <li>
              <span className="tabular-nums">
                {problemTime(problem.resolvedAt, now)}
              </span>
              : Marked as sorted
            </li>
          ) : null}
        </ol>
      </div>
    </div>
  );
}

/** A link to a report that has moved to the other list, or is out of reach. */
function NotListed({
  heading,
  id,
  status,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  id: string;
  status: ProblemStatus;
}) {
  const other = status === "open" ? "resolved" : "open";
  return (
    <div className="space-y-3">
      <h2
        className="text-lg font-semibold outline-none"
        id="problem-detail"
        ref={heading}
        tabIndex={-1}
      >
        This problem is not in this list
      </h2>
      <p className="text-base md:text-sm">
        {status === "open"
          ? "Somebody may have marked it as sorted, or it is in a building you do not look after."
          : "It may still be new, or further back in the list."}
      </p>
      <Button
        className="min-h-11 lg:min-h-0"
        render={<Link href={problemsHref({ problem: id, status: other })} />}
        variant="outline"
      >
        {status === "open" ? "Look in Sorted" : "Look in New"}
      </Button>
    </div>
  );
}
