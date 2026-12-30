import type {
  LessonRecordEntry,
  LessonRecordLesson,
  LessonRecordPublic,
} from "@barrelsgd/api-client";
import { checkWords, LESSON_LEVEL, lessonTitle } from "@/lib/lesson-level";
import { grenadaTime, grenadaToday } from "@/lib/read-sign-format";
import { shortDate } from "@/lib/training-status";

const CELL = "border-border border px-2 py-1.5 text-left align-top";
const COLUMNS = [
  "Lesson",
  "Level",
  "Day taught",
  "Taught by",
  "Signed off by",
  "Quick check",
];

const day = (iso: string) => shortDate(grenadaToday(new Date(iso)));

/** The part of the page that goes on paper: it says by itself what it is. */
export function LessonRecord({
  organisationName,
  record,
}: {
  organisationName: string;
  record: LessonRecordPublic;
}) {
  const needed = record.lessons.filter((lesson) => lesson.needed);
  const done = needed.filter(
    (lesson) => lesson.level === "alone" || lesson.level === "can_teach"
  );
  // Outside the reader's scope the lessons needed there are not known, not none.
  const neededElsewhere = record.job_hidden && record.works_here;
  const counted =
    needed.length > 0
      ? `${done.length} of ${needed.length} done alone`
      : "None";
  const neededWords = neededElsewhere ? "Not shown to you" : counted;
  const unknown = record.job_hidden ? "Not shown to you" : "Not recorded";
  const facts: [string, string][] = [
    ["Name", record.name],
    ["Organisation", organisationName],
    [
      "Department",
      `${record.department_name ?? unknown}${record.works_here ? "" : " (does not work here today)"}`,
    ],
    ["Position", record.position ?? unknown],
    ["Lessons needed today", neededWords],
    [
      "Departments included",
      record.covers ? record.covers.join(", ") : "All departments",
    ],
    ["Printed from", `${grenadaTime(record.made_at)}, ${record.made_by_name}`],
  ];
  return (
    <article
      aria-labelledby="record-heading"
      className="min-w-0 space-y-4 [overflow-wrap:anywhere]"
      data-print-only
    >
      <h2 className="text-xl font-semibold break-words" id="record-heading">
        Lesson record of {record.name}
      </h2>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr] print:grid-cols-[auto_1fr]">
        {facts.map(([label, value]) => (
          <div className="contents" key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="mb-2 min-w-0 font-medium break-words sm:mb-0 print:mb-0">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {record.lessons.length === 0 ? (
        <p>
          {record.covers
            ? "No lessons are recorded for this person in the departments you can see."
            : "No lessons are recorded for this person."}
        </p>
      ) : (
        <section aria-label="Lessons and levels" className="overflow-x-auto">
          <table className="w-full min-w-3xl table-fixed border-collapse text-sm print:w-[calc(100%-2px)] print:min-w-0">
            <thead>
              {/* Repeats on every sheet, so that a loose one can be placed. */}
              <tr className="hidden print:table-row">
                <th className="pb-1 text-left text-xs font-normal" colSpan={6}>
                  {record.name}, {organisationName},{" "}
                  {grenadaTime(record.made_at)}
                </th>
              </tr>
              <tr>
                {COLUMNS.map((column) => (
                  <th className={CELL} key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            {record.lessons.map((lesson) => (
              <LessonRows key={lesson.lesson_id} lesson={lesson} />
            ))}
          </table>
        </section>
      )}
      <div className="text-muted-foreground space-y-1 text-xs">
        <p>
          Levels: seen, done with help, done alone, can teach. The one with the
          latest day counts, unless it was withdrawn. The quick check shows the
          newest result; it gives no level.
        </p>
        <p>
          Signed off by is the person who recorded the level with their own
          account. Lessons are named as they are called now. This shows what
          colleagues recorded. It does not certify competency for a duty.
        </p>
      </div>
    </article>
  );
}

function LessonRows({ lesson }: { lesson: LessonRecordLesson }) {
  const rows = Math.max(1, lesson.entries.length);
  const marks = [
    lesson.department_name,
    lesson.ended ? "lesson ended" : null,
    lesson.needed || lesson.ended ? null : "not on their path today",
  ].filter(Boolean);
  const counts = lesson.entries.findLast((entry) => !entry.withdrawn_at);
  const [entry, ...earlier] = lesson.entries.toReversed();
  return (
    <tbody className="break-inside-avoid">
      <tr>
        <th className={CELL} rowSpan={rows} scope="rowgroup">
          <span className="block font-medium break-words">
            {lessonTitle(lesson)}
          </span>
          <span className="text-muted-foreground block text-xs font-normal">
            {marks.join(", ")}
          </span>
        </th>
        {entry ? (
          <EntryCells counts={entry === counts} entry={entry} />
        ) : (
          <td className={CELL} colSpan={4}>
            No level recorded
          </td>
        )}
        <td className={CELL} rowSpan={rows}>
          {lesson.check ? checkWords(lesson.check) : "None"}
        </td>
      </tr>
      {earlier.map((item) => (
        <tr key={item.id}>
          <EntryCells counts={item === counts} entry={item} />
        </tr>
      ))}
    </tbody>
  );
}

function EntryCells({
  counts,
  entry,
}: {
  counts: boolean;
  entry: LessonRecordEntry;
}) {
  return (
    <>
      <td className={CELL}>
        <span className={counts ? "font-semibold" : undefined}>
          {LESSON_LEVEL[entry.level].label}
        </span>
        {counts ? <span className="block text-xs">Counts now</span> : null}
        {entry.withdrawn_at ? (
          <span className="block text-xs">
            Withdrawn {day(entry.withdrawn_at)}
            {entry.withdrawn_by_name ? ` by ${entry.withdrawn_by_name}` : ""}
          </span>
        ) : null}
      </td>
      <td className={CELL}>{shortDate(entry.taught_on)}</td>
      <td className={CELL}>{entry.trained_by_name}</td>
      <td className={CELL}>
        {entry.recorded_by_name}
        <span className="block text-xs">{day(entry.recorded_at)}</span>
      </td>
    </>
  );
}
