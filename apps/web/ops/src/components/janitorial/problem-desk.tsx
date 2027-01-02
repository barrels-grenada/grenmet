"use client";

import type { SupervisorProblem } from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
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
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { PanelEmpty } from "@/components/panel";
import type { ProblemStatus, ProblemView } from "@/lib/janitorial/problems";
import {
  handledFor,
  isHandled,
  newProblems,
  PROBLEM_LABELS,
  photoCount,
  problemCount,
  problemsHref,
  problemTime,
  seenAt,
  timeInText,
} from "@/lib/janitorial/problems";
import { errorMessage, resolveProblem, takeProblem } from "./api";
import { ProblemPhoto } from "./problem-photo";

const NOTE_LIMIT = 500;

type Step = "handled" | "new" | "sorted";

function stepOf(problem: ProblemView): Step {
  if (problem.status === "resolved") return "sorted";
  return isHandled(problem) ? "handled" : "new";
}

const STEP_LABELS: Record<Step, string> = {
  handled: "Being handled",
  new: "New",
  sorted: "Sorted",
};

const STEP_VARIANTS = {
  handled: "light-info",
  new: "light-warning",
  sorted: "light-success",
} as const satisfies Record<Step, string>;

function emptyText(
  status: ProblemStatus,
  page: number,
  listed: number,
  partial: boolean
): string {
  if (status === "open" && partial) {
    // New reports may well stand on another page, so nothing is ruled out here.
    return listed > 0
      ? "None on this page. Look at the other pages too."
      : "No reports on this page. Go back to the newer ones.";
  }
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
  partial = false,
  problems,
  selectedId,
  status,
}: {
  /** Server time of this list, so both sides write the same "Yesterday". */
  now: string;
  page: number;
  /** There are reports on other pages. */
  partial?: boolean;
  problems: ProblemView[];
  selectedId: string | null;
  status: ProblemStatus;
}) {
  const router = useRouter();
  // Kept per report, so looking at another one does not lose what was typed.
  const [notes, setNotes] = useState<Record<string, string>>({});
  // The API's latest answer. A sorted report leaves the list and its answer stays
  // open; one just taken on counts until the list is read again.
  const [saved, setSaved] = useState<{
    list: ProblemView[];
    problem: ProblemView;
  } | null>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const opened = useRef(selectedId);

  const sorted = saved?.problem.status === "resolved" ? saved.problem : null;
  const taken =
    saved?.problem.status === "open" && saved.list === problems
      ? saved.problem
      : null;
  const listed =
    status === "open"
      ? problems
          .filter((problem) => problem.id !== sorted?.id)
          .map((problem) => (problem.id === taken?.id ? taken : problem))
      : problems;
  const selected =
    sorted?.id === selectedId
      ? sorted
      : (listed.find((problem) => problem.id === selectedId) ?? null);
  const groups =
    status === "open"
      ? [
          { id: "new", problems: newProblems(listed), title: "New" },
          {
            id: "handled",
            problems: listed.filter(isHandled),
            title: "Being handled",
          },
        ]
      : [{ id: "sorted", problems: listed, title: "Sorted" }];

  useEffect(() => {
    if (opened.current === selectedId) return;
    opened.current = selectedId;
    (detailHeading.current ?? listHeading.current)?.focus();
  }, [selectedId]);

  function onSaved(problem: ProblemView) {
    // Sent with it, so nothing is left to keep.
    if (problem.status === "resolved") {
      setNotes(({ [problem.id]: _sent, ...others }) => others);
    }
    setSaved({ list: problems, problem });
    detailHeading.current?.focus();
    toast.success(
      problem.status === "resolved"
        ? "Problem sorted"
        : "You are handling this problem"
    );
    router.refresh();
  }

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className={cn("space-y-6", selectedId && "hidden lg:block")}>
        {groups.map((group, index) =>
          index > 0 && group.problems.length === 0 ? null : (
            <section
              aria-labelledby={`problems-${group.id}`}
              className="space-y-3"
              key={group.id}
            >
              <h2
                className="text-lg font-semibold outline-none"
                id={`problems-${group.id}`}
                ref={index === 0 ? listHeading : undefined}
                tabIndex={-1}
              >
                {group.title}
                {status === "open" && group.problems.length > 0
                  ? `, ${problemCount(group.problems.length, partial)}`
                  : ""}
              </h2>
              {group.problems.length === 0 ? (
                <PanelEmpty>
                  {emptyText(status, page, listed.length, partial)}
                </PanelEmpty>
              ) : (
                <ul className="divide-border divide-y border-y">
                  {group.problems.map((problem) => (
                    <li key={problem.id}>
                      <ProblemRow
                        current={problem.id === selectedId}
                        href={problemsHref({
                          page,
                          problem: problem.id,
                          status,
                        })}
                        now={now}
                        problem={problem}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )
        )}
      </div>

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
              onSaved={onSaved}
              problem={selected}
            />
          ) : (
            <NotListed
              heading={detailHeading}
              id={selectedId}
              note={notes[selectedId] ?? ""}
              partial={partial}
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
        {problem.scannedAt && !problem.resolvedAt ? ", sent late" : ""}
        {photos ? (
          <>
            <Camera aria-hidden="true" className="ml-1 size-4" />
            {photos}
          </>
        ) : null}
      </span>
      {isHandled(problem) && problem.handledSince ? (
        <span className="text-sm break-words tabular-nums">
          With {problem.handledBy || "somebody"} for{" "}
          {handledFor(problem.handledSince, now)}
        </span>
      ) : null}
    </Link>
  );
}

function ProblemDetail({
  heading,
  note,
  now,
  onNote,
  onSaved,
  problem,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  note: string;
  now: string;
  onNote: (note: string) => void;
  onSaved: (problem: ProblemView) => void;
  problem: ProblemView;
}) {
  const { photos } = problem;
  const seen = seenAt(problem, now);
  return (
    <>
      <header className="space-y-1">
        <Badge variant={STEP_VARIANTS[stepOf(problem)]}>
          {STEP_LABELS[stepOf(problem)]}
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
          reported by {problem.reporter}.{seen ? ` Sent late, ${seen}.` : ""}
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
        {problem.description.trim() || "Reported without a text."}
      </p>

      {problem.status === "open" ? (
        <OpenActions
          note={note}
          now={now}
          onNote={onNote}
          onSaved={onSaved}
          problem={problem}
        />
      ) : (
        <>
          <UnsavedNote note={note} />
          <SortedAnswer now={now} problem={problem} />
        </>
      )}
    </>
  );
}

/** Take it on, or mark it as sorted; both stay possible until it is sorted. */
function OpenActions({
  note,
  now,
  onNote,
  onSaved,
  problem,
}: {
  note: string;
  now: string;
  onNote: (note: string) => void;
  onSaved: (problem: ProblemView) => void;
  problem: ProblemView;
}) {
  const id = useId();
  const me = useSessionUser().full_name;
  const router = useRouter();
  const [error, setError] = useState("");
  const [refreshing, startRefresh] = useTransition();
  const sort = useMutation({
    mutationFn: () => resolveProblem(problem.id, { note: note.trim() || null }),
  });
  const take = useMutation({ mutationFn: () => takeProblem(problem.id) });
  const saving = sort.isPending || take.isPending || refreshing;
  const handled = isHandled(problem);
  const handledByMe =
    problem.handledByMe ?? (Boolean(me) && problem.handledBy === me);

  async function save(work: () => Promise<SupervisorProblem>, failed: string) {
    setError("");
    try {
      onSaved({ ...problem, ...(await work()) });
    } catch (caught) {
      setError(errorMessage(caught, failed));
      if (
        typeof caught === "object" &&
        caught !== null &&
        "status" in caught &&
        caught.status === 409
      ) {
        startRefresh(() => router.refresh());
      }
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    return save(
      sort.mutateAsync,
      "The problem was not marked as sorted. Try again."
    );
  }

  return (
    <form
      autoComplete="off"
      className="max-w-prose space-y-4"
      onSubmit={submit}
    >
      {handled && problem.handledSince ? (
        <p className="text-base font-medium break-words md:text-sm">
          {problem.handledBy || "Somebody"} is handling this since{" "}
          {timeInText(problem.handledSince, now)}
        </p>
      ) : null}
      <Field>
        <FieldLabel htmlFor={`${id}-note`}>Note (optional)</FieldLabel>
        <Textarea
          aria-describedby={`${id}-help`}
          id={`${id}-note`}
          maxLength={NOTE_LIMIT}
          onChange={(event) => onNote(event.target.value)}
          placeholder="e.g. New washer fitted"
          // What is typed now would not go with it, and would be lost.
          readOnly={sort.isPending}
          value={note}
        />
        <FieldDescription id={`${id}-help`}>
          Only supervisors read this note. A sorted problem cannot be opened
          again.
        </FieldDescription>
      </Field>
      <FieldError>{error}</FieldError>
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        {handled && handledByMe ? null : (
          <Button
            disabled={saving}
            onClick={() =>
              save(
                take.mutateAsync,
                "It was not saved that you are handling this. Try again."
              )
            }
            size="touch"
            type="button"
            variant={handled ? "outline" : "default"}
          >
            {handled ? "Take it over" : "I am handling this"}
          </Button>
        )}
        <Button
          disabled={saving}
          size="touch"
          type="submit"
          variant={handled ? "default" : "outline"}
        >
          Mark as sorted
        </Button>
      </div>
    </form>
  );
}

/** What was typed when somebody else was quicker: to read, and to copy. */
function UnsavedNote({ note }: { note: string }) {
  if (!note.trim()) return null;
  return (
    <section
      aria-label="Your note"
      className="max-w-prose space-y-1 rounded-lg border p-4 text-base md:text-sm"
    >
      <h3 className="font-medium">Your note was not saved</h3>
      <p className="break-words whitespace-pre-line">{note}</p>
    </section>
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
            ? ` ${timeInText(problem.resolvedAt, now)}`
            : null}
          {problem.resolvedBy ? ` by ${problem.resolvedBy}` : null}
        </p>
        {problem.resolutionNote ? (
          <p className="break-words whitespace-pre-line">
            {problem.resolutionNote}
          </p>
        ) : null}
      </div>
      <div>
        <h3 className="font-medium">What happened</h3>
        <ol aria-label="What happened" className="mt-2 space-y-2">
          <li>
            <span className="tabular-nums">
              {problemTime(problem.scannedAt ?? problem.reportedAt, now)}
            </span>
            : {reporter} reported it
          </li>
          {problem.scannedAt ? (
            <li>
              <span className="tabular-nums">
                {problemTime(problem.reportedAt, now)}
              </span>
              : The report arrived, sent late
            </li>
          ) : null}
          {problem.handledSince ? (
            <li>
              <span className="tabular-nums">
                {problemTime(problem.handledSince, now)}
              </span>
              : {problem.handledBy || "Somebody"} took it on
            </li>
          ) : null}
          {problem.resolvedAt ? (
            <li>
              <span className="tabular-nums">
                {problemTime(problem.resolvedAt, now)}
              </span>
              : {problem.resolvedBy || "Somebody"} marked it as sorted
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
  note,
  partial,
  status,
}: {
  heading: RefObject<HTMLHeadingElement | null>;
  id: string;
  note: string;
  partial: boolean;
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
          ? `Somebody may have marked it as sorted, or it is in a building you do not look after.${partial ? " It may also be on another page." : ""}`
          : "It may still be new, or further back in the list."}
      </p>
      <UnsavedNote note={note} />
      <Button
        className="min-h-11 lg:min-h-0"
        render={<Link href={problemsHref({ problem: id, status: other })} />}
        variant="outline"
      >
        {status === "open" ? "Look in Sorted" : "Look in Open"}
      </Button>
    </div>
  );
}
