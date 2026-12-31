import { NextResponse } from "next/server";
import type { Refusal } from "@/lib/action-route";
import { UNSURE } from "@/lib/safety/refusals";

/** The typed fields worth giving back, by the names of the forms. */
const LABELS: Record<string, string> = {
  title: "Title",
  description: "Description",
  location: "Place",
  occurred: "Date and time",
  due: "To be done by",
  reason: "Reason",
  rationale: "Why this risk",
  note: "Note",
  what_happened: "What happened",
  unsafe_acts: "Unsafe acts",
  unsafe_conditions: "Unsafe conditions",
  why1: "Question 1",
  answer1: "Answer 1",
  why2: "Question 2",
  answer2: "Answer 2",
  why3: "Question 3",
  answer3: "Answer 3",
  why4: "Question 4",
  answer4: "Answer 4",
  why5: "Question 5",
  answer5: "Answer 5",
  root_cause: "Root cause",
  // Tickets.
  place: "Where it is",
  what: "What is wrong",
  text: "Text",
};

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escaped = (text: string) =>
  text.replace(/[&<>"']/gu, (c) => ESCAPES[c] ?? "");

const STYLE =
  "body{font:16px/1.5 system-ui,sans-serif;max-width:42rem;margin:0 auto;padding:1.5rem}textarea{display:block;box-sizing:border-box;width:100%;font:inherit;margin:.25rem 0 1rem}dd{margin:0 0 .75rem;white-space:pre-wrap;overflow-wrap:anywhere}a{display:inline-block;padding:.6rem 0}:root{color-scheme:light dark}";

function headingFor(message: string, status: number, unsure: string): string {
  if (message === unsure) return "Check whether this was saved";
  return status === 207 ? "Only a part was saved" : "This was not saved";
}

/**
 * The answer to a refused post when scripts are off: why, and every word the
 * person typed, to copy. A redirect would lose the text, and a cookie would
 * leave the details on a shared computer.
 */
export function keptTextPage(
  back: string | ((raw: unknown) => string),
  /** What these forms say when it is not known whether it was saved. */
  unsure = UNSURE
) {
  return ({ message, now, raw, status }: Refusal): NextResponse => {
    const address = typeof back === "string" ? back : back(raw);
    const heading = headingFor(message, status, unsure);
    const typed = Object.entries((raw ?? {}) as Record<string, unknown>)
      .filter(
        (field): field is [string, string] =>
          Object.hasOwn(LABELS, field[0]) &&
          typeof field[1] === "string" &&
          field[1].trim() !== ""
      )
      .map(
        ([name, value]) =>
          `<label>${LABELS[name]}<textarea readonly rows="4">\n${escaped(value)}</textarea></label>`
      )
      .join("");
    const current = (now ?? [])
      .map(
        ({ label, text }) =>
          `<dt><strong>${escaped(label)}</strong></dt><dd>${escaped(text)}</dd>`
      )
      .join("");
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${heading}</title><style>${STYLE}</style></head><body><main><h1>${heading}</h1><p>${escaped(message)}</p>${current ? `<h2>What the issue says now</h2><dl>${current}</dl>` : ""}${typed ? "<h2>What you typed</h2><p>Copy what you need before you go back.</p>" : ""}${typed}<p><a href="${escaped(address)}">Back to the page</a></p></main></body></html>`;
    return new NextResponse(html, {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/html; charset=utf-8",
      },
      status,
    });
  };
}
