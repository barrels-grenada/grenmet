import type { Page } from "@playwright/test";
import { HR_BODY_LIMIT_BYTES } from "../../apps/web/hr/src/lib/body-limit";
import { PROXY_BODY_LIMIT_BYTES } from "../../apps/web/ops/src/lib/proxy-body-limit";
import { bodyTooLargeResponse } from "../../packages/ui/src/lib/request-body-limit";
import { appUrl, expect, host, test } from "./staging";

/**
 * The request body cap on the HR and Ops Workers (#2351): runbook step 4a in
 * docs/operations/hr-on-workers.md and ops-on-workers.md, run after every
 * staging deploy. Per app, a body one byte over the cap gets the Worker's own
 * 413, a body at the cap does not, and the sign-in page still loads.
 *
 * The page sends each request; the suite's Access route adds the token in
 * Node (access-headers.ts), so the token never enters the page, and the config
 * records no trace. Nobody signs in, and the POSTs go to /api/health, which
 * answers GET only, so nothing is stored. Caps and the 413 come from the code
 * they check, so the test cannot drift from them.
 */
const APPS = [
  { app: "hr", cap: HR_BODY_LIMIT_BYTES },
  { app: "ops", cap: PROXY_BODY_LIMIT_BYTES },
] as const;

const PROBE_PATH = "/api/health";
// The Workers deploy runs beside the staging pipeline, so the smoke can start
// before the new Worker is live: ask for the 413 every 30 s, at 0 to 120 s (at
// most five over-cap bodies per app). expect.poll makes no call that would land
// within one interval of its deadline, hence 150 s. A missing cap still fails.
const ASK_EVERY_MS = 30_000;
const WAIT_FOR_CAP_MS = 150_000;
/** The status the poll sees when the request itself failed, for example mid-deploy. */
const REQUEST_FAILED = -1;
const AUTH_HOST_URL = appUrl("auth");
// The auth page names the app, or uses the plain heading when it cannot (apps/web/auth/src/app/page.tsx).
const SIGN_IN_HEADING = /^sign in or create an account(?: for .+)?$/iu;

interface Answer {
  cacheControl: string | null;
  contentType: string | null;
  status: number;
  /** The body, for a 413 only. */
  text: string;
}

/** POSTs `size` zero bytes to `path` from the page, same origin, no cookies. */
function post(page: Page, path: string, size: number): Promise<Answer> {
  return page.evaluate(
    async ({ target, bytes }) => {
      const response = await fetch(target, {
        body: new Uint8Array(bytes),
        cache: "no-store",
        credentials: "omit",
        headers: { "content-type": "application/octet-stream" },
        method: "POST",
      });
      return {
        cacheControl: response.headers.get("cache-control"),
        contentType: response.headers.get("content-type"),
        status: response.status,
        text: response.status === 413 ? await response.text() : "",
      };
    },
    { target: path, bytes: size }
  );
}

test.describe("Workers request body cap, HR and Ops", {
  // @staging-only: the cap runs in each app's Workers entry, which the local journeys stack does not run.
  tag: ["@journey-workers-body-limit", "@staging-only"],
}, () => {
  // The browser logs the 413 and the 405 (/api/health answers GET only) as failed loads.
  test.use({ pageHealthExpectedStatuses: [405, 413] });
  // The wait below already covers a late deploy. A retry would only repeat the
  // large bodies, and a pass on retry fails the run anyway (failOnFlakyTests).
  test.describe.configure({ retries: 0, timeout: WAIT_FOR_CAP_MS + 60_000 });

  for (const { app, cap } of APPS) {
    test(`${app}: a body over the cap gets the Worker's 413, one at the cap does not, sign-in loads`, async ({
      page,
      stagingDomain,
    }) => {
      const ours = bodyTooLargeResponse();
      const probe = await page.goto(host(stagingDomain, app, PROBE_PATH));
      expect(probe?.status(), `${app}: health page`).toBe(200);

      const answers: Answer[] = [];
      await expect
        .poll(
          async () => {
            try {
              const answer = await post(page, PROBE_PATH, cap + 1);
              answers.push(answer);
              return answer.status;
            } catch {
              // Ask again next round; a cap that never answers 413 still fails.
              return REQUEST_FAILED;
            }
          },
          {
            intervals: [ASK_EVERY_MS],
            message: `${app}: one byte over the cap`,
            timeout: WAIT_FOR_CAP_MS,
          }
        )
        .toBe(413);
      const over = answers.at(-1);
      // The Worker's 413, not one from the edge: its text, no-store, plain text.
      expect(over?.text, `${app}: 413 body`).toBe(await ours.text());
      expect(over?.cacheControl, `${app}: 413 Cache-Control`).toBe(
        ours.headers.get("cache-control")
      );
      expect(over?.contentType, `${app}: 413 Content-Type`).toBe(
        ours.headers.get("content-type")
      );

      // 405 from /api/health: the body reached the app, past Access and the cap.
      const atCap = await post(page, PROBE_PATH, cap);
      expect(atCap.status, `${app}: at the cap`).toBe(405);

      await page.goto(host(stagingDomain, app, "/signin"));
      await expect(page).toHaveURL(AUTH_HOST_URL);
      await expect(
        page.getByRole("heading", { level: 1, name: SIGN_IN_HEADING })
      ).toBeVisible();
    });
  }
});
