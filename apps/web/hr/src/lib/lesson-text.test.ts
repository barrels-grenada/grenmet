import { describe, expect, it } from "vitest";
import { lessonBlocks, textRuns } from "@/lib/lesson-text";

const plain = (text: string) => [{ kind: "plain", text }];

describe("lessonBlocks", () => {
  it("reads headings, steps, bullets and paragraphs", () => {
    expect(
      lessonBlocks(
        "## Steps\r\n1. Open it.\r\n\r\n2. Read\r\nit.\r\n- One\r\n3. Close it.\r\n\r\nTwo lines\r\nof one paragraph."
      )
    ).toEqual([
      { kind: "heading", runs: plain("Steps") },
      {
        items: [plain("Open it."), [...plain("Read"), ...plain(" it.")]],
        kind: "steps",
        start: 1,
      },
      { items: [plain("One")], kind: "bullets" },
      // The number that was typed, not 1 again.
      { items: [plain("Close it.")], kind: "steps", start: 3 },
      { kind: "paragraph", runs: plain("Two lines of one paragraph.") },
    ]);
  });

  it("starts a new list after a paragraph", () => {
    const kinds = lessonBlocks("1. One\n\nWords\n\n1. One again").map(
      (block) => block.kind
    );
    expect(kinds).toEqual(["steps", "paragraph", "steps"]);
  });

  it("is empty for an empty text", () => {
    expect(lessonBlocks(" \n\n")).toEqual([]);
  });
});

describe("textRuns", () => {
  it("reads bold, italics and an address without its full stop", () => {
    expect(
      textRuns("Press **Save**, *never* twice: https://lessons.example.org/a.")
    ).toEqual([
      { kind: "plain", text: "Press " },
      { kind: "bold", text: "Save" },
      { kind: "plain", text: ", " },
      { kind: "italic", text: "never" },
      { kind: "plain", text: " twice: " },
      {
        href: "https://lessons.example.org/a",
        kind: "link",
        text: "https://lessons.example.org/a",
      },
      { kind: "plain", text: "." },
    ]);
  });

  it("links nothing but https and leaves HTML as words", () => {
    const text =
      "*.txt and *.csv javascript:alert(1) http://a.example <b>3 * 4 * 5</b>";
    expect(textRuns(text)).toEqual(plain(text));
  });
});
