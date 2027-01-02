/** The longest link a field takes. */
const LONGEST = 2000;
const WEB_ADDRESS = /^https?:\/\/\S+$/u;

/** Whether a link, of any form, has a name or password written in it. */
export function carriesSignIn(value: string): boolean {
  // The base only lets a path or a //host link be read; it has no sign-in.
  const base = "https://base.invalid";
  // An address nothing can read is treated as unsafe.
  if (!URL.canParse(value, base)) return true;
  const { username, password } = new URL(value, base);
  return Boolean(username || password);
}

/** A full web address that readers can be sent to, with no sign-in written in it. */
export function isWebAddress(value: unknown): boolean {
  if (typeof value !== "string" || value.length > LONGEST) return false;
  if (!(WEB_ADDRESS.test(value) && URL.canParse(value))) return false;
  return !carriesSignIn(value);
}
