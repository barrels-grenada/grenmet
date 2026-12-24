import type { ReactNode } from "react";
import type { TextRun } from "@/lib/lesson-text";
import { lessonBlocks } from "@/lib/lesson-text";

function Run({ run }: { run: TextRun }): ReactNode {
  if (run.kind === "bold") {
    return <strong>{run.text}</strong>;
  }
  if (run.kind === "italic") {
    return <em>{run.text}</em>;
  }
  if (run.kind === "link") {
    return (
      <a
        className="break-all underline underline-offset-4"
        href={run.href}
        rel="noopener noreferrer"
        target="_blank"
      >
        {run.text}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  }
  return run.text;
}

// A saved text does not change while it is shown, so the place is the identity.
function Runs({ runs }: { runs: TextRun[] }) {
  let at = 0;
  return runs.map((run) => {
    at += run.text.length;
    return <Run key={at} run={run} />;
  });
}

/** The text of a lesson. Typed marks become elements; HTML is never read as HTML. */
export function LessonText({ body }: { body: string }) {
  const keyed = lessonBlocks(body).map((block, place) => ({ block, place }));
  return (
    <div className="max-w-prose space-y-4 break-words">
      {keyed.map(({ block, place }) => {
        if ("runs" in block) {
          return block.kind === "heading" ? (
            <h2 className="pt-2 text-lg font-semibold" key={place}>
              <Runs runs={block.runs} />
            </h2>
          ) : (
            <p key={place}>
              <Runs runs={block.runs} />
            </p>
          );
        }
        const List = block.kind === "steps" ? "ol" : "ul";
        const items = block.items.map((runs, order) => ({ order, runs }));
        return (
          <List
            className={`space-y-2 pl-6 ${block.kind === "steps" ? "list-decimal" : "list-disc"}`}
            key={place}
            {...(block.kind === "steps" ? { start: block.start } : {})}
          >
            {items.map((item) => (
              <li key={item.order}>
                <Runs runs={item.runs} />
              </li>
            ))}
          </List>
        );
      })}
    </div>
  );
}
