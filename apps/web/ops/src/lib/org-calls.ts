import "server-only";

import type { ActionResult } from "@/lib/actions";
import { failure, loadFailure, membershipFor } from "@/lib/actions";
import { OpsApiError } from "@/lib/api";
import { ONCE_REASONS } from "@/lib/once";

type Failed = ReturnType<typeof loadFailure>;
type Load<T> = Promise<
  { kind: "ok"; organisationName: string; data: T } | Failed
>;

/** Reads for one organisation; a slug the person is not in is "not-found". */
export async function load<T>(
  token: string,
  slug: string,
  read: (orgId: string) => Promise<T>
): Load<T> {
  try {
    const membership = await membershipFor(token, slug);
    if (!membership) return { kind: "not-found" };
    const { id, name } = membership.organisation;
    return { kind: "ok", organisationName: name, data: await read(id) };
  } catch (error) {
    return loadFailure(error);
  }
}

/** Writes keep the API's own sentence: it says what to do next. */
export function refusal(error: unknown, conflict: string): ActionResult {
  const result = failure(error);
  const detail = error instanceof OpsApiError ? error.detail : undefined;
  const said = detail && (ONCE_REASONS[detail] ?? detail);
  if (result.kind === "conflict") {
    return { kind: "conflict", message: said ?? conflict };
  }
  return said && (result.kind === "failed" || result.kind === "forbidden")
    ? { kind: result.kind, message: said }
    : result;
}

/** The API said no. Anything else (no answer, a broken one) leaves it open. */
export function wasRefused(error: unknown): boolean {
  return (
    error instanceof OpsApiError && error.status >= 400 && error.status < 500
  );
}

const UNSURE =
  "We could not confirm whether this was saved. Your text is still here. Look at the page in a new tab before you send it again.";

/** A failed write never says "not saved" when that is not known. */
export async function write(
  token: string,
  slug: string,
  conflict: string,
  run: (orgId: string) => Promise<ActionResult>
): Promise<ActionResult> {
  let membership: Awaited<ReturnType<typeof membershipFor>>;
  try {
    membership = await membershipFor(token, slug);
  } catch (error) {
    return refusal(error, conflict);
  }
  if (!membership) return { kind: "not-found" };
  try {
    return await run(membership.organisation.id);
  } catch (error) {
    return wasRefused(error)
      ? refusal(error, conflict)
      : { kind: "unsure", message: UNSURE };
  }
}
