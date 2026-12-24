// Removes the comments of a source file (comments are not shown to anyone), and
// leaves string literals alone: the `/*` inside "**/*" opens no comment.
// A line comment starts a line or follows a space, so a URL is not cut.
//
// Known limit: the scanner does not parse regular expressions or JSX text. A lone
// backtick in either opens a "template" that runs to the next backtick, and a lone
// quote one that runs to the end of its line, so comments inside that stretch are
// kept as source: a word that stands in such a comment is then found. A `/*` inside
// a regular expression opens a "comment", so the code up to the next `*/` is removed:
// a word of its own in that stretch is then missed. The files tied here have neither
// today.
const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/u;
const SPACE = /\s/u;
const QUOTES = new Set(['"', "'", "`"]);

/** The end of the string literal that starts at `start` (a quote). */
function stringEnd(text, start) {
  const quote = text[start];
  let end = start + 1;
  while (end < text.length && text[end] !== quote) {
    // A quote or backtick cannot run past the line unless it is a template.
    if (quote !== "`" && text[end] === "\n") return end - 1;
    end += text[end] === "\\" ? 2 : 1;
  }
  return Math.min(end, text.length - 1);
}

/** The file's code, without its comments; a file that is not code is unchanged. */
export function stripComments(file, text) {
  if (!CODE_FILE.test(file)) return text;
  let out = "";
  let at = 0;
  while (at < text.length) {
    const char = text[at];
    const next = text[at + 1];
    if (QUOTES.has(char)) {
      const end = stringEnd(text, at);
      out += text.slice(at, end + 1);
      at = end + 1;
    } else if (char === "/" && next === "*") {
      const close = text.indexOf("*/", at + 2);
      out += " ";
      at = close < 0 ? text.length : close + 2;
    } else if (
      char === "/" &&
      next === "/" &&
      (at === 0 || SPACE.test(text[at - 1]))
    ) {
      const newline = text.indexOf("\n", at);
      at = newline < 0 ? text.length : newline;
    } else {
      out += char;
      at += 1;
    }
  }
  return out;
}
