import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

// React Query holds a read without signal and goes on with it when the signal is back.
// Code that waits for such a read and then sends something sends it later by itself.
// So these stand here, with the reason why nothing goes out late: `await` or `.then` on
// refetch, fetchQuery, fetchInfiniteQuery or ensureQueryData. The test sees no other
// spelling, and no read that comes through another function. In front of a write, call
// the API client directly, through `useReadBeforeSending`.
const KNOWN: Record<string, { reads: number; why: string }> = {
  "components/users/account-activation.tsx": {
    reads: 2,
    why: "after the write; nothing is sent after it",
  },
  "components/wxproducts/old-hours-approval.tsx": {
    reads: 1,
    why: "after the approval; it holds the button until the list is fresh, nothing is sent after it",
  },
};

const src = path.resolve(import.meta.dirname, "..");
const SOURCE = /\.tsx?$/u;
const TEST = /\.test\.tsx?$/u;
const NAMES = "refetch|fetchQuery|fetchInfiniteQuery|ensureQueryData";
const WAITED_FOR = new RegExp(
  `\\bawait\\s+(?:[\\w$]+[?!]?\\s*\\.\\s*)*(?:${NAMES})\\(|\\.(?:${NAMES})\\([^;]*?\\)\\s*\\.then\\(`,
  "gu"
);

function waitedFor(code: string): number {
  return code.match(WAITED_FOR)?.length ?? 0;
}

it("finds a read that is waited for, in the usual ways to write it", () => {
  for (const code of [
    "await list.refetch();",
    "await refetch();",
    "const x = await props.list?.refetch();",
    "await client.fetchQuery({ queryKey });",
    "await client\n  .ensureQueryData({ queryKey });",
    "list.refetch().then(send);",
    "client.fetchQuery({ queryKey }).then(send);",
  ]) {
    expect(waitedFor(code), code).toBe(1);
  }
  expect(waitedFor("onClick={() => list.refetch()}")).toBe(0);
});

it("knows every read of the portal that is waited for in these ways", () => {
  const found: Record<string, number> = {};
  for (const name of readdirSync(src, { encoding: "utf8", recursive: true })) {
    if (!SOURCE.test(name) || TEST.test(name)) continue;
    const reads = waitedFor(readFileSync(path.join(src, name), "utf8"));
    if (reads > 0) found[name.replaceAll(path.sep, "/")] = reads;
  }
  expect(found).toEqual(
    Object.fromEntries(
      Object.entries(KNOWN).map(([name, { reads }]) => [name, reads])
    )
  );
});
