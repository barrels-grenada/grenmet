// Unit tests for the shared Playwright kit (tests/kit, #1259). Node 24 runs
// the TypeScript files directly; only the kit files that import nothing at run
// time are loaded here (totp, accounts, data, storage-state).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { accountForWorker, accountPool } from "../../tests/kit/accounts.ts";
import { createDataFactory, newRunId } from "../../tests/kit/data.ts";
import {
  hasJourneyMarker,
  requireJourneyStack,
} from "../../tests/kit/journey-guard.ts";
import {
  createMailbox,
  extractCode,
  parseMessages,
} from "../../tests/kit/mailbox.ts";
import {
  declinedConsent,
  sessionStorageState,
} from "../../tests/kit/storage-state.ts";
import { claimFolder, claimTotp, totpCode } from "../../tests/kit/totp.ts";

register(new URL("../../tests/kit/extensionless-hook.mjs", import.meta.url));

const NOT_BASE32 = /not base32/u;
const FIVE_BITS = /.{1,5}/gu;
const NON_LOCAL = /non-local API/u;
const NO_FREE_STEP = /No free authenticator step/u;
const NON_EMPTY = /non-empty/u;
const NOT_JSON = /not valid JSON/u;
const NO_ACCOUNT = /Worker 2 has no account/u;
const VALID_EMAIL = /^[a-z0-9-]+@example\.com$/u;
const SLUG = /^hair-beauty-run-7-\d+$/u;
const NOT_A_DATE = /not a date/u;
const NO_JANE_MAIL = /No email to jane@example.com/u;
const SEARCH_URL = /\/api\/v1\/search\?query=to%3A%22nobody%40example\.com%22/u;
const NOT_LOCAL_MAIL = /local and CI test stack only/u;
const NO_MAIL = /No email to nobody@example.com/u;
const CI_RUN_ID = /^123-[0-9a-f]{6}$/u;

// Built at run time so no key-shaped literal sits in the file.
function base32(text) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...Buffer.from(text)]
    .map((byte) => byte.toString(2).padStart(8, "0"))
    .join("");
  return (bits.match(FIVE_BITS) ?? [])
    .map((chunk) => alphabet[Number.parseInt(chunk.padEnd(5, "0"), 2)])
    .join("");
}

// RFC 6238 appendix B: the SHA-1 secret "12345678901234567890", 8 digits there,
// the last 6 here.
const RFC_SECRET = base32("12345678901234567890");

test("totpCode matches the RFC 6238 vectors", () => {
  assert.equal(totpCode(RFC_SECRET, 59_000), "287082");
  assert.equal(totpCode(RFC_SECRET, 1_111_111_109_000), "081804");
  assert.equal(totpCode(RFC_SECRET, 1_234_567_890_000), "005924");
  assert.throws(() => totpCode("not*base32"), NOT_BASE32);
});

test("claimTotp never hands out the same step twice", async () => {
  const root = await mkdtemp(join(tmpdir(), "e2e-kit-totp-"));
  // Step 100 starts at 3_000_000 ms. The clock reads 3_005_000 (25 s left),
  // then stays in that step for the second claim, which must wait for step 101.
  const clock = [3_005_000, 3_006_000, 3_031_000];
  const waits = [];
  const options = {
    root,
    now: () => clock.shift() ?? 3_031_000,
    onWait: (ms) => waits.push(ms),
    sleep: () => Promise.resolve(),
  };
  const first = await claimTotp(RFC_SECRET, options);
  const second = await claimTotp(RFC_SECRET, options);
  assert.equal(first, totpCode(RFC_SECRET, 3_005_000));
  assert.equal(second, totpCode(RFC_SECRET, 3_031_000));
  assert.notEqual(first, second);
  assert.equal(waits.length, 1);
  const [folder] = await readdir(join(root, "grenmet-staging-totp"));
  assert.deepEqual(
    (await readdir(join(root, "grenmet-staging-totp", folder))).sort(),
    ["100", "101"]
  );
});

test("accountPool reads the list, then the staging variables, then the local seed", () => {
  const listed = JSON.stringify([
    { email: "a@example.com", password: "pw-one-aaaa" },
    { email: "b@example.com", password: "pw-two-bbbb", totpSecret: "AAAA" },
  ]);
  const pool = accountPool({ E2E_ACCOUNTS: listed });
  assert.deepEqual(
    pool.map((account) => account.email),
    ["a@example.com", "b@example.com"]
  );
  assert.equal(pool[0].totpSecret, undefined);
  assert.equal(pool[1].totpSecret, "AAAA");

  assert.deepEqual(
    accountPool({
      STAGING_E2E_EMAIL: "s@example.com",
      STAGING_E2E_PASSWORD: "p",
    }),
    [{ email: "s@example.com", password: "p" }]
  );
  assert.deepEqual(accountPool({}), [
    { email: "admin@example.com", password: "changethis" },
  ]);
  assert.throws(() => accountPool({ E2E_ACCOUNTS: "[]" }), NON_EMPTY);
  assert.throws(
    () => accountPool({ E2E_API_URL: "https://api.staging.barrels.gd/api/v1" }),
    NON_LOCAL
  );
  for (const url of ["http://localhost:8000", "http://[::1]:8000/api/v1"]) {
    assert.equal(accountPool({ E2E_API_URL: url }).length, 1);
  }
  assert.throws(() => accountPool({ E2E_ACCOUNTS: "{" }), NOT_JSON);
});

test("accountForWorker gives each worker its own account and refuses to share", () => {
  const pool = accountPool({
    E2E_ACCOUNTS: JSON.stringify([
      { email: "a@example.com", password: "pw-one-aaaa" },
      { email: "b@example.com", password: "pw-two-bbbb" },
    ]),
  });
  assert.equal(accountForWorker(pool, 0).email, "a@example.com");
  assert.equal(accountForWorker(pool, 1).email, "b@example.com");
  assert.throws(() => accountForWorker(pool, 2), NO_ACCOUNT);
});

test("the data factory makes unique, valid values that carry the run id", () => {
  const data = createDataFactory("run-7");
  const emails = new Set([data.email(), data.email(), data.email("Jane Doe")]);
  assert.equal(emails.size, 3);
  for (const email of emails) {
    assert.match(email, VALID_EMAIL);
    assert.ok(email.includes("run-7"));
  }
  assert.match(data.slug("Hair & Beauty!"), SLUG);
  assert.notEqual(data.name(), data.name());
  assert.notEqual(newRunId({}), newRunId({}));
  assert.match(newRunId({ GITHUB_RUN_ID: "123" }), CI_RUN_ID);
});

test("sessionStorageState builds the host-only HttpOnly session cookie", () => {
  const consent = declinedConsent("http://localhost:3000", 0);
  const state = sessionStorageState({
    cookieName: "auth_session",
    sessionToken: "token-value",
    expiresAt: "2030-01-01T00:00:00Z",
    origin: "http://localhost:3000",
    origins: [consent],
  });
  assert.deepEqual(state.cookies, [
    {
      name: "auth_session",
      value: "token-value",
      domain: "localhost",
      path: "/",
      expires: 1_893_456_000,
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
  assert.deepEqual(state.origins, [consent]);
  assert.equal(
    sessionStorageState({
      cookieName: "c",
      sessionToken: "t",
      expiresAt: "2030-01-01T00:00:00Z",
      origin: "https://auth.staging.barrels.gd",
    }).cookies[0].secure,
    true
  );
  assert.throws(
    () =>
      sessionStorageState({
        cookieName: "c",
        sessionToken: "t",
        expiresAt: "never",
        origin: "http://localhost:3000",
      }),
    NOT_A_DATE
  );
});

test("claimTotp gives up after a bounded number of waits", async () => {
  const root = await mkdtemp(join(tmpdir(), "e2e-kit-totp-"));
  // The clock never leaves step 100, whose claim file exists after the first call.
  const options = {
    root,
    now: () => 3_005_000,
    sleep: () => Promise.resolve(),
    maxWaits: 2,
  };
  await claimTotp(RFC_SECRET, options);
  await assert.rejects(claimTotp(RFC_SECRET, options), NO_FREE_STEP);
});

// A clock that jumps 30 seconds on every read, so a wait times out at once.
function jumpingClock() {
  let tick = 0;
  return () => {
    tick += 30_000;
    return tick;
  };
}

const mailJson = (messages) => async () => ({
  ok: true,
  status: 200,
  json: async () => ({ messages }),
});

test("the mailbox reads a code from the subject, the newest message and the body", async () => {
  assert.equal(extractCode("123456 is your Barrels code"), "123456");
  assert.equal(extractCode("order 1234567 and 12345"), undefined);
  const messages = [
    {
      ID: "old",
      Subject: "111111 is your Barrels code",
      To: [{ Address: "Jane@Example.com" }],
      Created: "2026-12-09T10:00:00Z",
    },
    {
      ID: "new",
      Subject: "222222 is your Barrels code",
      To: [{ Address: "jane@example.com" }],
      Created: "2026-12-09T10:05:00Z",
    },
    {
      ID: "other",
      Subject: "333333 is your Barrels code",
      To: [{ Address: "someone@example.com" }],
      Created: "2026-12-09T10:06:00Z",
    },
    { ID: 7, Subject: "bad", To: [], Created: "2026-12-09T10:06:00Z" },
  ];
  assert.equal(parseMessages({ messages }).length, 3);
  assert.deepEqual(parseMessages(null), []);
  const mailbox = createMailbox("http://127.0.0.1:8025/", {
    request: mailJson(messages),
  });
  assert.equal(await mailbox.waitForCode({ to: "jane@example.com" }), "222222");
  // `since` skips what arrived before the request that matters.
  await assert.rejects(
    createMailbox("http://127.0.0.1:8025", {
      request: mailJson(messages),
      now: jumpingClock(),
      sleep: () => Promise.resolve(),
    }).waitForCode({
      to: "jane@example.com",
      since: Date.parse("2026-12-09T10:10:00Z"),
    }),
    NO_JANE_MAIL
  );
});

test("the mailbox falls back to the body, waits for mail and refuses a remote catcher", async () => {
  const requests = [];
  const answers = [
    { messages: [] },
    {
      messages: [
        {
          ID: "m1",
          Subject: "Your sign-in",
          To: [{ Address: "nobody@example.com" }],
          Created: "2026-12-09T10:00:00Z",
        },
      ],
    },
    { Text: "Your code is 482913. It expires soon." },
  ];
  const mailbox = createMailbox("http://localhost:8025", {
    request: (url) => {
      requests.push(url);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(answers.shift()),
      });
    },
    sleep: () => Promise.resolve(),
  });
  assert.equal(
    await mailbox.waitForCode({ to: "nobody@example.com" }),
    "482913"
  );
  assert.equal(requests.length, 3);
  assert.match(requests[0], SEARCH_URL);
  await assert.rejects(
    createMailbox("http://localhost:8025", {
      request: mailJson([]),
      now: jumpingClock(),
      sleep: () => Promise.resolve(),
    }).waitForMail({ to: "nobody@example.com" }),
    NO_MAIL
  );
  assert.throws(
    () => createMailbox("https://mail.example.com"),
    NOT_LOCAL_MAIL
  );
});

// The journey guard (tests/kit/journey-guard.ts): a sign-in or an emailed-code
// request is allowed only on the browser-journeys stack, so a developer's own API
// never receives a credential from a journey.
const JOURNEY_TITLE = "<title>Barrels Grenada (browser journeys)</title>";
const PLAIN_TITLE = "<title>Barrels Grenada</title>";
const API_PATH = /\/api\/v1/u;
const NOT_JOURNEY_API = /is not the browser-journeys API/u;
const MARKER_MISSING_IN_CI = /Journey stack marker missing in CI/u;

function scalarPage(html, { ok = true } = {}) {
  const calls = [];
  const fetchImpl = (url) => {
    calls.push(String(url));
    return Promise.resolve(new Response(html, { status: ok ? 200 : 503 }));
  };
  return { calls, fetchImpl };
}

test("requireJourneyStack resolves on the journey stack and reads its /scalar page", async () => {
  const { calls, fetchImpl } = scalarPage(`<html>${JOURNEY_TITLE}</html>`);
  await requireJourneyStack("http://127.0.0.1:8000/api/v1", fetchImpl);
  assert.deepEqual(calls, ["http://127.0.0.1:8000/scalar"]);
});

test("requireJourneyStack refuses a developer API before anything else is sent", async () => {
  const { fetchImpl } = scalarPage(`<html>${PLAIN_TITLE}</html>`);
  await assert.rejects(
    requireJourneyStack("http://127.0.0.1:8000/api/v1", fetchImpl),
    (error) =>
      error.message.startsWith("Refusing to sign in: http://127.0.0.1:8000 ") &&
      error.message.includes("is not the browser-journeys API") &&
      !API_PATH.test(error.message)
  );
});

test("requireJourneyStack refuses an unreachable API and a failed reference page", async () => {
  const unreachable = () => Promise.reject(new TypeError("fetch failed"));
  await assert.rejects(
    requireJourneyStack("http://127.0.0.1:8000/api/v1", unreachable),
    NOT_JOURNEY_API
  );
  const { fetchImpl } = scalarPage(`<html>${JOURNEY_TITLE}</html>`, {
    ok: false,
  });
  await assert.rejects(
    requireJourneyStack("http://127.0.0.1:8000/api/v1", fetchImpl),
    NOT_JOURNEY_API
  );
});

test("the marker counts only in the title, not in the page body", async () => {
  const { fetchImpl } = scalarPage(
    "<html><body>(browser journeys)</body></html>"
  );
  assert.equal(
    await hasJourneyMarker("http://127.0.0.1:8000/api/v1", fetchImpl),
    false
  );
});

// signInViaApi (tests/kit/session.ts) must refuse before it sends any credential:
// the fake API records every call, and a refusal leaves only the marker read.
const SIGN_IN_API = "http://127.0.0.1:8000/api/v1";
const SCALAR = "http://127.0.0.1:8000/scalar";
const ACCOUNT = { email: "tester@example.com", password: "not-a-real-secret" };
const REFUSED = /Refusing to sign in/u;
const STILL_LIMITED = /failed with status 429/u;
const WRONG_PASSWORD = /failed with status 400/u;

function fakeApi({ title, unreachable = false }) {
  const calls = [];
  const fetchImpl = (url, init = {}) => {
    calls.push({
      url: String(url),
      method: init.method ?? "GET",
      ...(init.redirect && { redirect: init.redirect }),
    });
    if (unreachable) {
      return Promise.reject(new TypeError("fetch failed"));
    }
    if (String(url) === SCALAR) {
      return Promise.resolve(
        new Response(`<html>${title}</html>`, { status: 200 })
      );
    }
    return Promise.resolve(
      new Response(
        JSON.stringify({
          session_token: "session-token",
          session_expires_at: "2027-01-01T00:00:00Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
  };
  return { calls, fetchImpl };
}

test("signInViaApi refuses a developer API and sends no credential", async () => {
  const { signInViaApi } = await import("../../tests/kit/session.ts");
  const { calls, fetchImpl } = fakeApi({ title: PLAIN_TITLE });
  await assert.rejects(signInViaApi(SIGN_IN_API, ACCOUNT, fetchImpl), REFUSED);
  assert.deepEqual(calls, [{ url: SCALAR, method: "GET" }]);
});

test("signInViaApi refuses an unreachable API and sends no credential", async () => {
  const { signInViaApi } = await import("../../tests/kit/session.ts");
  const { calls, fetchImpl } = fakeApi({ title: "", unreachable: true });
  await assert.rejects(signInViaApi(SIGN_IN_API, ACCOUNT, fetchImpl), REFUSED);
  assert.equal(
    calls.some((call) => call.method === "POST"),
    false
  );
});

test("signInViaApi signs in on the journey stack after the marker check", async () => {
  const { signInViaApi } = await import("../../tests/kit/session.ts");
  const { calls, fetchImpl } = fakeApi({ title: JOURNEY_TITLE });
  const session = await signInViaApi(SIGN_IN_API, ACCOUNT, fetchImpl);
  assert.equal(session.sessionToken, "session-token");
  assert.deepEqual(
    calls.map((call) => call.method),
    ["GET", "GET", "POST"]
  );
  assert.equal(calls[1].url, SCALAR);
  assert.equal(calls[2].url, `${SIGN_IN_API}/auth/sessions`);
  // A redirect would carry the password to an API nobody checked.
  assert.equal(calls[2].redirect, "error");
});

/**
 * The marker page, then sign-in answers with these statuses in turn (the last
 * repeats). `titles` are the marker page's titles in turn, `body` goes with a 429.
 */
function limitedApi(
  statuses,
  { titles = [JOURNEY_TITLE], body = { error: "Rate limit exceeded" } } = {}
) {
  let reads = 0;
  let posts = 0;
  const waits = [];
  const fetchImpl = (url) => {
    if (String(url) === SCALAR) {
      const title = titles[Math.min(reads, titles.length - 1)];
      reads += 1;
      return Promise.resolve(new Response(`<html>${title}</html>`));
    }
    const status = statuses[Math.min(posts, statuses.length - 1)];
    posts += 1;
    if (status === 429) {
      return Promise.resolve(Response.json(body, { status }));
    }
    return Promise.resolve(
      Response.json(
        {
          session_token: "session-token",
          session_expires_at: "2027-01-01T00:00:00Z",
        },
        { status }
      )
    );
  };
  const wait = (ms) => {
    waits.push(ms);
    return Promise.resolve();
  };
  return { fetchImpl, posts: () => posts, wait, waits };
}

test("signInViaApi waits for its turn when the sign-ins of this minute are used up", async () => {
  const { signInViaApi } = await import("../../tests/kit/session.ts");
  const api = limitedApi([429, 429, 200]);
  const session = await signInViaApi(
    SIGN_IN_API,
    ACCOUNT,
    api.fetchImpl,
    api.wait
  );
  assert.equal(session.sessionToken, "session-token");
  assert.equal(api.posts(), 3);
  assert.equal(api.waits.length, 2);
});

test("signInViaApi gives up on a limit that outlasts the minute, and never repeats a refusal", async () => {
  const { signInViaApi } = await import("../../tests/kit/session.ts");
  const limited = limitedApi([429]);
  await assert.rejects(
    signInViaApi(SIGN_IN_API, ACCOUNT, limited.fetchImpl, limited.wait),
    STILL_LIMITED
  );
  const waited = limited.waits.reduce((sum, ms) => sum + ms, 0);
  assert.ok(waited > 60_000 && waited < 90_000);
  const refused = limitedApi([400]);
  await assert.rejects(
    signInViaApi(SIGN_IN_API, ACCOUNT, refused.fetchImpl, refused.wait),
    WRONG_PASSWORD
  );
  assert.equal(refused.posts(), 1);
  assert.deepEqual(refused.waits, []);
});

test("signInViaApi sends nothing more when another API answers after the wait", async () => {
  const { signInViaApi } = await import("../../tests/kit/session.ts");
  const api = limitedApi([429, 200], {
    titles: [JOURNEY_TITLE, JOURNEY_TITLE, PLAIN_TITLE],
  });
  await assert.rejects(
    signInViaApi(SIGN_IN_API, ACCOUNT, api.fetchImpl, api.wait),
    REFUSED
  );
  assert.equal(api.posts(), 1);
  assert.equal(api.waits.length, 1);
});

test("signInViaApi sends nothing when another API answers after the code is claimed", async () => {
  const { signInViaApi } = await import("../../tests/kit/session.ts");
  const api = limitedApi([200], { titles: [JOURNEY_TITLE, PLAIN_TITLE] });
  const claimedAtCheck = [];
  // A new secret each run: a step claimed by an earlier run would mean a wait.
  const totpSecret = Array.from(
    randomBytes(16),
    (byte) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[byte % 32]
  ).join("");
  await assert.rejects(
    signInViaApi(
      SIGN_IN_API,
      { ...ACCOUNT, totpSecret },
      (url) => {
        claimedAtCheck.push(existsSync(claimFolder(totpSecret)));
        return api.fetchImpl(url);
      },
      api.wait
    ),
    REFUSED
  );
  assert.equal(api.posts(), 0);
  // One check before the code is claimed and one after it.
  assert.deepEqual(claimedAtCheck, [false, true]);
});

test("signInViaApi does not try a locked account again", async () => {
  const { signInViaApi } = await import("../../tests/kit/session.ts");
  const api = limitedApi([429], {
    body: {
      detail: "Account temporarily locked due to repeated failed logins",
    },
  });
  await assert.rejects(
    signInViaApi(SIGN_IN_API, ACCOUNT, api.fetchImpl, api.wait),
    STILL_LIMITED
  );
  assert.equal(api.posts(), 1);
  assert.deepEqual(api.waits, []);
});

// isJourneyStack decides every journey skip (#4342): off the stack a journey skips
// locally, but in CI (where e2e.yml starts the stack) it must fail, never skip green.
async function withStack(html, ci, run) {
  const { isJourneyStack } = await import("../../tests/kit/journey-stack.ts");
  const realFetch = globalThis.fetch;
  const realCi = process.env.CI;
  globalThis.fetch = () => Promise.resolve(new Response(html, { status: 200 }));
  if (ci) process.env.CI = "true";
  else delete process.env.CI;
  try {
    return await run(isJourneyStack);
  } finally {
    globalThis.fetch = realFetch;
    if (realCi === undefined) delete process.env.CI;
    else process.env.CI = realCi;
  }
}

test("isJourneyStack is true on the journey stack, in CI or not", async () => {
  for (const ci of [true, false]) {
    assert.equal(
      await withStack(`<html>${JOURNEY_TITLE}</html>`, ci, (isJourneyStack) =>
        isJourneyStack("http://127.0.0.1:8000/api/v1")
      ),
      true
    );
  }
});

test("isJourneyStack is false off the stack locally, so a journey skips", async () => {
  assert.equal(
    await withStack(`<html>${PLAIN_TITLE}</html>`, false, (isJourneyStack) =>
      isJourneyStack("http://127.0.0.1:8000/api/v1")
    ),
    false
  );
});

test("isJourneyStack throws off the stack in CI, so a journey cannot skip green", async () => {
  await assert.rejects(
    withStack(`<html>${PLAIN_TITLE}</html>`, true, (isJourneyStack) =>
      isJourneyStack("http://127.0.0.1:8000/api/v1")
    ),
    MARKER_MISSING_IN_CI
  );
});
