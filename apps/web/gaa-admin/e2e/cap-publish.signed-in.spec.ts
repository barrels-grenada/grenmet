import {
  type APIRequestContext,
  type BrowserContext,
  expect,
  test,
} from "@playwright/test";
import { accountPool, newRunId, processEnv } from "../../../../tests/kit";
import { CAP_ACCOUNT_INDEX, ORIGIN } from "./cap-accounts";
import { freshStorageState } from "./fresh-session";
import { isJourneyStack } from "./journey-stack";

// A forecaster writes a warning, validates it, requests review, approves and
// publishes it in the CAP desk (gaa-admin /cap), and the warning appears in the
// public feed: the alert API, the RSS feed and the CAP XML document. The draft is
// saved through the desk's own route first (the composer's area and hazard
// pickers have their own tests). The warning's other outputs (PDF, social image,
// email, push) are worker jobs and wait for the worker in the journey stack.

const API_URL = processEnv.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1";
const API_ORIGIN = API_URL.replace(/\/api\/v1\/?$/u, "");
const HEADLINE_PREFIX = "E2E journey warning";
const GRENADA = [
  [-61.8, 12.0],
  [-61.7, 12.2],
  [-61.6, 12.1],
  [-61.8, 12.0],
];
const REVIEWED_LABEL =
  "I have reviewed this saved alert and its validation results.";
const HOURS = 3_600_000;

interface PublicAlert {
  id: string;
  identifier: string;
  info: { headline?: string | null }[];
  lifecycle_state: string;
}

async function publicAlerts(
  request: APIRequestContext
): Promise<PublicAlert[]> {
  const response = await request.get(`${API_ORIGIN}/api/cap/latest-active`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { data: PublicAlert[] }).data;
}

/** Withdraws through the desk's route, so a retry never meets an earlier attempt. */
async function withdraw(
  context: BrowserContext,
  alertId: string
): Promise<void> {
  const response = await context.request.post(
    `/api/v1/cap/alerts/${alertId}/cancel`,
    {
      data: { note: "End-to-end journey cleanup" },
      // The app's proxy refuses a change that does not come from its own origin.
      headers: { origin: ORIGIN },
    }
  );
  expect(response.status(), "withdrawing the journey's warning").toBe(200);
}

test("a warning is approved and published in the desk and reaches the public feed", {
  tag: "@journey-cap-publish",
}, async ({ browser, request }) => {
  test.skip(
    !(await isJourneyStack(API_URL)),
    "Runs only against the browser-journeys API (scripts/verification/e2e-api.sh)."
  );
  const context = await browser.newContext({
    storageState: await freshStorageState(
      CAP_ACCOUNT_INDEX,
      accountPool(processEnv)[0]
    ),
  });
  const headline = `${HEADLINE_PREFIX} ${newRunId(processEnv)}`;
  let alertId: string | undefined;
  let published = false;

  try {
    // Start clean: withdraw any warning of an earlier attempt of this journey.
    for (const left of (await publicAlerts(request)).filter((alert) =>
      alert.info.some((info) => info.headline?.startsWith(HEADLINE_PREFIX))
    )) {
      await withdraw(context, left.id);
    }

    const now = Date.now();
    const created = await context.request.post("/api/v1/cap/alerts", {
      headers: { origin: ORIGIN },
      data: {
        sender: "cap@example.com",
        sent: new Date(now - 60_000).toISOString(),
        status: "Actual",
        msg_type: "Alert",
        scope: "Public",
        info: [
          {
            language: "en",
            categories: ["Met"],
            event: "Heavy Rainfall",
            urgency: "Expected",
            severity: "Severe",
            certainty: "Likely",
            effective: new Date(now - 60_000).toISOString(),
            expires: new Date(now + 6 * HOURS).toISOString(),
            headline,
            description: "Heavy rainfall is expected across Grenada.",
            instruction: "Monitor official updates.",
            areas: [
              { kind: "POLYGON", area_desc: "Grenada", polygons: [GRENADA] },
            ],
          },
        ],
      },
    });
    expect(created.status()).toBe(201);
    const draft = (await created.json()) as PublicAlert;
    alertId = draft.id;

    // Not in the public feed while it is a draft.
    expect(
      (await publicAlerts(request)).filter((alert) => alert.id === alertId)
    ).toHaveLength(0);

    // The desk: every step starts from a fresh validation and the review tick.
    const desk = await context.newPage();
    await desk.goto(`/cap/admin/${alertId}`);
    const steps = [
      { button: "Request review", state: "SUBMITTED" },
      { button: "Record approval", state: "APPROVED" },
      { button: "Publish CAP alert", state: "PUBLISHED" },
    ];
    for (const step of steps) {
      await desk.getByRole("button", { name: "Validate alert" }).click();
      await expect(desk.getByText("Validation passed.")).toBeVisible();
      await desk.getByLabel(REVIEWED_LABEL).check();
      await desk.getByRole("button", { name: step.button }).click();
      await expect(desk.getByText(`CAP state: ${step.state}.`)).toBeVisible();
    }
    published = true;
    // The public feed: exactly this warning, in the list, the RSS feed and the
    // CAP XML document, found by its own identifier.
    const { identifier } = draft;
    await expect
      .poll(
        async () =>
          (await publicAlerts(request)).filter((alert) => alert.id === alertId)
            .length
      )
      .toBe(1);
    const single = await request.get(
      `${API_ORIGIN}/api/cap/alerts/${identifier}`
    );
    expect(single.status()).toBe(200);
    expect(((await single.json()) as PublicAlert).lifecycle_state).toBe(
      "PUBLISHED"
    );
    await expect
      .poll(async () => {
        const rss = await request.get(`${API_ORIGIN}/api/cap/rss.xml`);
        return rss.ok() && (await rss.text()).includes(identifier);
      })
      .toBe(true);
    const xml = await request.get(`${API_ORIGIN}/api/cap/${identifier}.xml`);
    expect(xml.status()).toBe(200);
    const document = await xml.text();
    expect(document).toContain(`<identifier>${identifier}</identifier>`);
    expect(document).toContain(headline);
  } finally {
    // Only a published warning can be withdrawn; a failure before that must
    // show its own error, and the context closes either way.
    try {
      if (alertId && published) {
        await withdraw(context, alertId);
      }
    } finally {
      await context.close();
    }
  }
});
