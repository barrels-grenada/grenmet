"use client";

import type { AnswerPublic, OpenFinding, Section } from "@barrelsgd/api-client";
import { useEffect, useRef, useState } from "react";
import { BESIDE } from "@/components/controls";
import { PointForm } from "@/components/inspections/point-form";
import { useWriter } from "@/components/writer";
import type { Standing } from "@/lib/inspections/answer";
import { shortDay } from "@/lib/report-format";

/** The faults an earlier round reported for this point and nobody solved. */
function Known({ findings }: { findings: OpenFinding[] }) {
  return findings.map((finding) => (
    <p className="border-l-2 pl-3" key={finding.finding_id}>
      Reported before, still open: {finding.title} (
      {shortDay(finding.raised_at.slice(0, 10))}
      {finding.work_order_number
        ? `, work order ${finding.work_order_number}`
        : ""}
      )
    </p>
  ));
}

/** The checklist to fill in. Each point is saved by itself and stays on the page. */
export function AnswerSheet({
  action,
  answers,
  faults,
  known,
  now,
  once,
  photos,
  place,
  sections,
  withheld = false,
}: Readonly<{
  action: string;
  /** The answers so far, by the key of their point. */
  answers: Record<string, Standing>;
  /** The faults behind those answers that need a decision, by point. */
  faults?: Record<string, AnswerPublic[]>;
  known: OpenFinding[];
  /** The server's clock when the page was made. */
  now: number;
  /** One id per point, for a browser without scripts. */
  once: Record<string, string>;
  /** `/api/photos/<org>`. */
  photos: string;
  place: string | null;
  sections: Section[];
  /** What others reported is hidden from this person. */
  withheld?: boolean;
}>) {
  const me = useWriter();
  const [given, setGiven] = useState<Record<string, Standing>>(answers);
  const [behindThem, setBehindThem] = useState(faults ?? {});
  // The order of answers is by time, and the clock of a phone can be wrong.
  const behind = useRef(0);
  useEffect(() => {
    // When the answer arrived, not when the scripts were ready: on a slow phone
    // that is seconds later.
    const [arrival] = performance.getEntriesByType(
      "navigation"
    ) as PerformanceNavigationTiming[];
    // After "Back" the page can be newer than the document it stands in.
    const here =
      arrival?.responseStart &&
      new URL(arrival.name).pathname === window.location.pathname;
    const read = here
      ? performance.timeOrigin + arrival.responseStart
      : Date.now();
    behind.current = now - read;
  }, [now]);
  const points = sections.flatMap((section) => section.criteria);
  const done = points.filter((point) => given[point.key]).length;
  const waiting = points.filter((p) => behindThem[p.key]?.length).length;
  return (
    <>
      <p aria-live="polite">
        {done} of {points.length} points answered. Each answer is saved when you
        press it.
        {waiting > 0
          ? ` ${waiting} ${waiting === 1 ? "has a fault" : "have faults"} to decide about.`
          : ""}
      </p>
      {sections.map((section) => (
        <section aria-labelledby={`part-${section.key}`} key={section.key}>
          <h2 className="text-lg font-semibold" id={`part-${section.key}`}>
            {section.title}
          </h2>
          <ol className="divide-y">
            {section.criteria.map((criterion) => {
              const open = known.filter(
                (finding) => finding.criterion_key === criterion.key
              );
              return (
                <li
                  className="@container scroll-mt-20 py-5"
                  id={`point-${criterion.key}`}
                  key={criterion.key}
                >
                  <div className={BESIDE}>
                    <div className="min-w-0 space-y-3">
                      <h3 className="font-medium">
                        {criterion.label}
                        {criterion.required === false ? " (optional)" : ""}
                      </h3>
                      {criterion.guidance ? (
                        <p className="text-muted-foreground break-words whitespace-pre-wrap">
                          {criterion.guidance}
                        </p>
                      ) : null}
                      <Known findings={open} />
                    </div>
                    <PointForm
                      action={action}
                      criterion={criterion}
                      faults={behindThem[criterion.key]}
                      known={open}
                      once={once[criterion.key] ?? ""}
                      onStands={(answer, behind) => {
                        const { key } = criterion;
                        setGiven((now) => ({ ...now, [key]: answer }));
                        setBehindThem((now) => ({ ...now, [key]: behind }));
                      }}
                      own={given[criterion.key]?.answered_by === me}
                      photos={photos}
                      place={place}
                      saved={given[criterion.key]}
                      skew={() => behind.current}
                      withheld={withheld}
                    />
                  </div>{" "}
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </>
  );
}
