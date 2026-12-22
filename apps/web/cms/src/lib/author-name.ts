/**
 * Request context that lets a server-side read include the saved names. Only for reads
 * whose result goes through `readableAuthorName`. A visitor's request cannot set it:
 * Payload starts each web request with an empty context.
 */
export const READ_AUTHOR_NAMES = "readAuthorNames";

const SPACES = /\s+/u;
const AT_SIGNS = /[@\uFE6B\uFF20]/u;

/**
 * The name saved on a post, as readers may see it, or null when there is none to
 * show (the site then shows the office).
 *
 * New posts save the name the API gives for the author (`shown_name`, the rule in
 * `src/auth/shown_names.py`). Older posts can hold text nobody chose to show, and
 * nothing marks them apart. So a post is signed only with a first and last name: one
 * word alone, a first word with no capital letter, or an "@" leaves the name out whole.
 */
export function readableAuthorName(saved: unknown): string | null {
  if (typeof saved !== "string") return null;
  const name = saved.trim();
  const [first = "", ...rest] = name.split(SPACES);
  const isName = rest.length > 0 && first !== first.toLowerCase();
  return isName && !AT_SIGNS.test(name) ? name : null;
}
