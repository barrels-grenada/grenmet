/** The longest link a field takes. */
const LONGEST = 2000;
const WEB_ADDRESS = /^https?:\/\/\S+$/u;

/** A full web address that readers can be sent to, with no sign-in written in it. */
export function isWebAddress(value: unknown): boolean {
  if (typeof value !== "string" || value.length > LONGEST) return false;
  if (!(WEB_ADDRESS.test(value) && URL.canParse(value))) return false;
  const { username, password } = new URL(value);
  return !(username || password);
}
