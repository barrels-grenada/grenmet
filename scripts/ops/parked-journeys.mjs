// Journeys of parked products warn and do not stop a release (#1634).
// parked-journeys.json is the one list. The staging reporter
// (tests/staging/safe-list-reporter.ts) applies it to a run and
// release-readiness.mjs applies it again to the run's log. Every doubt means
// blocking: a list that cannot be read, or that holds one bad entry, parks
// nothing.

export const PARKED_FILE = "scripts/ops/parked-journeys.json";

/** The label of a failed parked journey in the log, summary and report. */
export const PARKED_WARNING = "warning, parked product";

const SPEC_NAME = /^[a-z0-9-]+(?:\.signed-in)?\.spec\.ts$/u;
const WORD_BREAK = /[-.]/u;
// Sign-in, admin, GMS, CAP, eRegister, gmsdash, HR and the shared public
// journeys always block. A spec with one of these words cannot be parked.
const BLOCKING_WORDS = new Set([
  "a11y",
  "account",
  "admin",
  "auth",
  "cap",
  "eregister",
  "gms",
  "gmsdash",
  "hr",
  "products",
  "public",
  "sign",
  "signin",
  "sites",
  "workers",
]);

/** True for a journey that may never be parked. */
export function alwaysBlocks(spec) {
  return (
    spec.startsWith("signed") ||
    spec.split(WORD_BREAK).some((word) => BLOCKING_WORDS.has(word))
  );
}

/**
 * The parked spec names in the list's text. Empty (everything blocks) for a
 * parse error, anything but a list, or any entry that has no reason, names a
 * journey that always blocks, or fails `exists`.
 */
export function parkedSpecs(text, exists = () => true) {
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    return new Set();
  }
  if (!Array.isArray(list)) return new Set();
  const valid = list.every(
    (entry) =>
      typeof entry?.spec === "string" &&
      SPEC_NAME.test(entry.spec) &&
      typeof entry.reason === "string" &&
      entry.reason.trim() !== "" &&
      !alwaysBlocks(entry.spec) &&
      exists(entry.spec)
  );
  return new Set(valid ? list.map((entry) => entry.spec) : []);
}

/**
 * What parking changes in a finished run. `tests` is every planned test as
 * { title, spec, ran, outcome }. `warned` names the parked journeys that did
 * not pass. `status` turns a failed run into a passed one only when those are
 * the whole cause: no run-level error, and every other journey ran and is good.
 */
export function judgeRun({ status, runError, failOnFlaky, tests, parked }) {
  const bad = (test) =>
    test.outcome === "unexpected" || (failOnFlaky && test.outcome === "flaky");
  const warned = tests
    .filter((test) => parked.has(test.spec))
    .filter((test) => bad(test) || (!test.ran && status === "failed"))
    .map((test) => test.title);
  const onlyParked =
    status === "failed" &&
    !runError &&
    warned.length > 0 &&
    tests
      .filter((test) => !parked.has(test.spec))
      .every((test) => test.ran && !bad(test));
  return { status: onlyParked ? "passed" : status, warned };
}
