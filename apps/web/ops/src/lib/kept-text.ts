import { NextResponse } from "next/server";
import type { Refusal } from "@/lib/action-route";

/** The typed fields of the safety forms worth giving back, by name. */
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

const labelled = (name: string) =>
  Object.hasOwn(LABELS, name) ? LABELS[name] : undefined;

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
  "body{font:16px/1.5 system-ui,sans-serif;max-width:42rem;margin:0 auto;padding:1.5rem}textarea{display:block;box-sizing:border-box;width:100%;font:inherit;margin:.25rem 0 1rem}dd{margin:0 0 .75rem;white-space:pre-wrap;overflow-wrap:anywhere}a{display:inline-block;padding:.6rem 0}button{min-height:44px}:root{color-scheme:light dark}";

/** How every sentence for a lost answer starts. */
const NOT_SURE = "We could not confirm";

/** How every sentence for a second press starts. */
const SAVED = "This was saved already";

function headingFor(message: string, status: number): string {
  if (message.startsWith(SAVED)) return SAVED;
  if (message.startsWith(NOT_SURE)) return "Check whether this was saved";
  return status === 207 ? "Only a part was saved" : "This was not saved";
}

/**
 * The answer to a refused post when scripts are off: why, and every word the
 * person typed, to copy. A redirect would lose the text, and a cookie would
 * leave it on a shared computer.
 */
export function keptTextPage(
  back: string | ((raw: unknown) => string),
  labelOf: (
    name: string,
    form: Record<string, unknown>
  ) => string | undefined = labelled,
  replay?: { post: string; read: string }
) {
  return ({ message, now, raw, status }: Refusal): NextResponse => {
    const address = typeof back === "string" ? back : back(raw);
    const heading = headingFor(message, status);
    const form = (raw ?? {}) as Record<string, unknown>;
    const typed = Object.entries(form)
      .flatMap(([name, value]) => {
        const label = labelOf(name, form);
        return label && typeof value === "string" && value.trim() !== ""
          ? `<label>${escaped(label)}<textarea readonly rows="4">\n${escaped(value)}</textarea></label>`
          : [];
      })
      .join("");
    const current = (now ?? [])
      .map(
        ({ label, text }) =>
          `<dt><strong>${escaped(label)}</strong></dt><dd>${escaped(text)}</dd>`
      )
      .join("");
    const retry =
      replay && status === 502 && message.startsWith(NOT_SURE)
        ? `<form method="post" action="${escaped(replay.post)}">${Object.entries(
            form
          )
            .map(([name, value]) =>
              typeof value === "string"
                ? `<input type="hidden" name="${escaped(name)}" value="${escaped(value)}">`
                : ""
            )
            .join(
              ""
            )}<button type="submit">Repeat the same send</button></form>`
        : "";
    const link =
      status === 502 && message.startsWith(NOT_SURE)
        ? `<a href="${escaped(replay?.read ?? address)}" target="_blank" rel="noopener">Read current information in a new tab</a>`
        : `<a href="${escaped(address)}">Back to the page</a>`;
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${heading}</title><style>${STYLE}</style></head><body><main><h1>${heading}</h1><p>${escaped(message)}</p>${current ? `<h2>What it says now</h2><dl>${current}</dl>` : ""}${typed ? "<h2>What you typed</h2><p>Copy what you need before you go back.</p>" : ""}${typed}<p>${link}</p>${retry}</main></body></html>`;
    return new NextResponse(html, {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/html; charset=utf-8",
      },
      status,
    });
  };
}
