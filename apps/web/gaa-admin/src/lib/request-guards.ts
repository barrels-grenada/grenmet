// The shared rule: a change must come from this host's own pages.
export { isSameOrigin } from "@barrelsgd/auth/server";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** True for methods that change data and so need the same-origin check. */
export function isWriteMethod(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}
