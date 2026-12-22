/**
 * The name saved on a post, as readers may see it, or null when there is none to
 * show (the site then shows the office).
 *
 * New posts save the name the API gives for the author (`shown_name`, the rule in
 * `src/auth/shown_names.py`). Older posts can hold text nobody chose to show, and
 * there is no account to compare it with here. So, like `stored_name` in that file,
 * a value holding an "@" or starting with a lower-case word is left out whole.
 */
export function readableAuthorName(saved: unknown): string | null {
  if (typeof saved !== "string") return null;
  const name = saved.trim();
  const first = name.split(" ", 1)[0] ?? "";
  return name.includes("@") || first === first.toLowerCase() ? null : name;
}
