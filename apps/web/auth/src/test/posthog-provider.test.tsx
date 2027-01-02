// @vitest-environment jsdom
import { PrivacyChoicesButton } from "@barrelsgd/ui/components/consent-prompt";
import { PostHogProvider } from "@barrelsgd/ui/components/posthog-provider";
import {
  analyticsAllowedOnPath,
  CONSENT_KEY,
  CONSENT_MS,
  sanitizeEvent,
} from "@barrelsgd/ui/lib/analytics-policy";
import {
  captureEvent,
  capturePage,
  filterAnalyticsEvent,
  identifyUser,
  resetIdentity,
  startAnalytics,
  startCounting,
  stopAnalytics,
} from "@barrelsgd/ui/lib/analytics-runtime";
import { writeBrowserCookie } from "@barrelsgd/ui/lib/browser-cookie";
import { CONSENT_COOKIE, serializeConsent } from "@barrelsgd/ui/lib/consent";
import {
  forgetDeclineInMemory,
  readConsent,
  saveConsent,
} from "@barrelsgd/ui/lib/consent-store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ pathname: "/results", configured: true }));
const posthog = vi.hoisted(() => ({
  __loaded: false,
  init: vi.fn(),
  capture: vi.fn(),
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
  reset: vi.fn(),
  identify: vi.fn(),
  get_property: vi.fn(),
  get_distinct_id: vi.fn(),
}));
const sdkPath = await vi.hoisted(async () => {
  const { createRequire } = await import("node:module");
  const { resolve } = await import("node:path");
  return createRequire(resolve("../../../packages/ui/package.json")).resolve(
    "posthog-js"
  );
});
vi.mock(sdkPath, () => ({ default: posthog }));
vi.mock("next/navigation", () => ({ usePathname: () => state.pathname }));
vi.mock("@barrelsgd/ui/lib/analytics-policy", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@barrelsgd/ui/lib/analytics-policy")
  >()),
  configForOrigin: () => (state.configured ? config : null),
}));
const config = {
  app: "elections",
  environment: "development",
  origin: "http://localhost:3007",
  release: "test",
  ga4: "G-TEST123",
  posthog: { key: "test", host: "https://us.i.posthog.com" },
} as const;
function accept() {
  localStorage.setItem(
    CONSENT_KEY,
    JSON.stringify({ value: "accepted", expires: Date.now() + CONSENT_MS })
  );
}
/** Opens the prompt from the footer link instead of waiting for it to ask. */
function openChoices() {
  fireEvent.click(screen.getByRole("button", { name: "Privacy choices" }));
}
function show() {
  return render(
    <StrictMode>
      <PostHogProvider app="elections">
        <p>Content</p>
        <PrivacyChoicesButton />
      </PostHogProvider>
    </StrictMode>
  );
}
beforeEach(() => {
  stopAnalytics();
  forgetDeclineInMemory();
  localStorage.clear();
  writeBrowserCookie("_ga=; Max-Age=0");
  writeBrowserCookie(`${CONSENT_COOKIE}=; Max-Age=0; Path=/`);
  posthog.__loaded = false;
  vi.clearAllMocks();
  state.configured = true;
  state.pathname = "/results";
  posthog.init.mockImplementation(() => {
    posthog.__loaded = true;
  });
  Object.defineProperty(navigator, "globalPrivacyControl", {
    value: false,
    configurable: true,
  });
});
afterEach(cleanup);
it("collects Events discovery pages without exposing member or organiser routes", async () => {
  for (const path of [
    "/",
    "/events",
    "/events/public-slug",
    "/groups/public-slug",
  ]) {
    expect(analyticsAllowedOnPath("events", path)).toBe(true);
  }
  for (const path of [
    "/messages/private",
    "/network",
    "/people/member",
    "/saved",
    "/sign-in",
    "/dash/events/private",
  ]) {
    expect(analyticsAllowedOnPath("events", path)).toBe(false);
  }
  accept();
  state.pathname = "/events/public-slug";
  const view = render(
    <PostHogProvider app="events">Discovery</PostHogProvider>
  );
  await waitFor(() =>
    expect(document.getElementById("optional-google-analytics")).not.toBeNull()
  );
  state.pathname = "/messages/private";
  view.rerender(
    <PostHogProvider app="events">Private messages</PostHogProvider>
  );
  expect(screen.getByText("Private messages")).toBeTruthy();
  expect(screen.queryByText("Privacy settings")).toBeNull();
  expect(document.getElementById("optional-google-analytics")).toBeNull();
  expect(window.dataLayer).toHaveLength(0);
});
it("sends Google commands in the documented Arguments format and retains the queue on withdrawal", async () => {
  accept();
  await startAnalytics({ ...config, posthog: null });
  capturePage("/results", "results");
  const queue = window.dataLayer;
  expect(queue).toBeDefined();
  const commands = queue?.map((entry) => {
    expect(Object.prototype.toString.call(entry)).toBe("[object Arguments]");
    return Array.from(entry as IArguments);
  });
  expect(commands?.[0]).toMatchObject([
    "consent",
    "default",
    { analytics_storage: "granted", ad_storage: "denied" },
  ]);
  expect(commands).toContainEqual([
    "event",
    "page_view",
    expect.objectContaining({
      send_to: "G-TEST123",
      page_location: "http://localhost:3007/results",
    }),
  ]);
  stopAnalytics();
  expect(window.dataLayer).toBe(queue);
  expect(queue).toHaveLength(0);
});

it("keeps GA available if the optional PostHog SDK fails", async () => {
  accept();
  posthog.init.mockImplementation(() => {
    throw new Error("SDK unavailable");
  });
  posthog.capture.mockImplementationOnce(() => {
    throw new Error("capture unavailable");
  });
  await startAnalytics(config);
  expect(document.getElementById("optional-google-analytics")).not.toBeNull();
  capturePage("/results", "results");
  expect(
    window.dataLayer?.some(
      (entry) => Array.from(entry as IArguments)[0] === "event"
    )
  ).toBe(true);
});
it("does not load or persist optional identifiers before consent; decline stays off", () => {
  show();
  expect(screen.getByText("Content")).toBeTruthy();
  expect(posthog.init).not.toHaveBeenCalled();
  expect(document.querySelector("script")).toBeNull();
  expect(localStorage.length).toBe(0);
  expect(document.cookie).toBe("");
  openChoices();
  fireEvent.click(screen.getByRole("button", { name: "Decline" }));
  expect(readConsent()).toBe("declined");
  expect(posthog.init).not.toHaveBeenCalled();
  expect(document.querySelector("script")).toBeNull();
});
it("accepts once, deduplicates strict effects, and stops capture on withdrawal", async () => {
  const view = show();
  openChoices();
  fireEvent.click(screen.getByRole("button", { name: "Accept" }));
  await waitFor(() => expect(posthog.init).toHaveBeenCalledTimes(1));
  // Each page is counted twice over: ours, and PostHog's `$pageview`.
  await waitFor(() => expect(posthog.capture).toHaveBeenCalledTimes(2));
  await startAnalytics(config);
  capturePage("/results", "results");
  expect(posthog.capture).toHaveBeenCalledTimes(2);
  state.pathname = "/sources";
  view.rerender(
    <PostHogProvider app="elections">
      <p>Content</p>
      <PrivacyChoicesButton />
    </PostHogProvider>
  );
  await waitFor(() => expect(posthog.capture).toHaveBeenCalledTimes(4));
  localStorage.setItem("ph_test", "identifier");
  writeBrowserCookie("_ga=identifier");
  // Withdrawing is one tap in the reopened prompt.
  openChoices();
  expect(screen.getByText("You accepted analytics.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Decline" }));
  captureEvent("csv_download_clicked", {});
  expect(posthog.capture).toHaveBeenCalledTimes(4);
  expect(localStorage.getItem("ph_test")).toBeNull();
  expect(document.cookie).not.toContain("identifier");
  expect(document.getElementById("optional-google-analytics")).toBeNull();
});
it("honours browser opt-out, expiry, missing mappings and staff mounts", async () => {
  accept();
  Object.defineProperty(navigator, "globalPrivacyControl", {
    value: true,
    configurable: true,
  });
  await startAnalytics(config);
  expect(posthog.init).not.toHaveBeenCalled();
  expect(readConsent()).toBe("declined");
  Object.defineProperty(navigator, "globalPrivacyControl", {
    value: false,
    configurable: true,
  });
  localStorage.setItem(
    CONSENT_KEY,
    JSON.stringify({ value: "accepted", expires: Date.now() - 1 })
  );
  expect(readConsent()).toBeNull();
  state.configured = false;
  show();
  expect(posthog.init).not.toHaveBeenCalled();
  cleanup();
  render(
    <PostHogProvider apiHost="https://us.i.posthog.com" apiKey="legacy">
      Sign in
      <PrivacyChoicesButton />
    </PostHogProvider>
  );
  // A staff mount has no prompt to open.
  openChoices();
  expect(screen.queryByRole("region", { name: "Privacy choices" })).toBeNull();
  expect(posthog.init).not.toHaveBeenCalled();
});
it("rejects unknown events and sensitive properties and scrubs provider-added fields", async () => {
  expect(
    sanitizeEvent("elections", "prediction_share_completed", {
      method: "clipboard",
      prediction: "NDC",
    })
  ).toBeNull();
  expect(sanitizeEvent("elections", "workflow_completed", {})).toBeNull();
  expect(sanitizeEvent("gms", "year_selected", { year: "2022" })).toBeNull();
  accept();
  await startAnalytics(config);
  const result = filterAnalyticsEvent({
    uuid: "test",
    event: "csv_download_clicked",
    properties: {
      reviewed: {},
      token: "public",
      distinct_id: "anon",
      email: "private@example.test",
      $current_url: "https://example.test/?secret=private",
      $set: { name: "private" },
    },
  });
  expect(JSON.stringify(result)).not.toContain("private");
  expect(result?.properties).toMatchObject({
    app: "elections",
    schema_version: 1,
  });
  expect(
    filterAnalyticsEvent({ uuid: "x", event: "$autocapture", properties: {} })
  ).toBeNull();
});

it("keeps the prompt on Events routes where collection is off", () => {
  // The footer link did nothing outside `/`, `/events*` and `/groups*` (#2703).
  state.pathname = "/saved";
  render(
    <PostHogProvider app="events">
      <PrivacyChoicesButton />
    </PostHogProvider>
  );
  openChoices();
  fireEvent.click(screen.getByRole("button", { name: "Accept" }));
  expect(readConsent()).toBe("accepted");
  // Accepting here still starts nothing on a private route.
  expect(document.getElementById("optional-google-analytics")).toBeNull();
  expect(posthog.init).not.toHaveBeenCalled();
});

it("asks and stores the choice with no analytics configured for the site", () => {
  state.configured = false;
  show();
  openChoices();
  fireEvent.click(screen.getByRole("button", { name: "Accept" }));
  expect(readConsent()).toBe("accepted");
  expect(posthog.init).not.toHaveBeenCalled();
  expect(document.querySelector("script")).toBeNull();
});

/** A page where the person accepted earlier and both collectors are running. */
async function showCollecting() {
  accept();
  show();
  await waitFor(() => expect(posthog.init).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(posthog.capture).toHaveBeenCalledTimes(2));
  expect(document.getElementById("optional-google-analytics")).not.toBeNull();
  localStorage.setItem("ph_test", "identifier");
  writeBrowserCookie("_ga=identifier");
}

function expectCollectorsStopped() {
  expect(readConsent()).toBe("declined");
  expect(posthog.opt_out_capturing).toHaveBeenCalled();
  expect(document.getElementById("optional-google-analytics")).toBeNull();
  expect(localStorage.getItem("ph_test")).toBeNull();
  expect(document.cookie).not.toContain("identifier");
  // Only the page is still counted: no named action.
  captureEvent("csv_download_clicked", {});
  capturePage("/sources", "sources");
  expect(posthog.capture.mock.calls.slice(2).map(([name]) => name)).toEqual([
    "page_viewed",
    "$pageview",
  ]);
}

/** A Decline made in another tab of this site: the local key changes. */
function declineInAnotherTab() {
  localStorage.setItem(
    CONSENT_KEY,
    JSON.stringify({ value: "declined", expires: Date.now() + CONSENT_MS })
  );
}

/** A Decline made on another Barrels site: only the shared cookie changes. */
function declineOnAnotherSite() {
  writeBrowserCookie(
    `${CONSENT_COOKIE}=${serializeConsent({ choice: "declined", decidedAt: Date.now() })}; Path=/`
  );
}

it("stops the collectors when a Decline arrives from another tab", async () => {
  await showCollecting();
  declineInAnotherTab();
  fireEvent(window, new Event("storage"));
  expectCollectorsStopped();
});

it("stops the collectors when the window regains focus after a Decline on another Barrels site", async () => {
  await showCollecting();
  declineOnAnotherSite();
  // Nothing tells this page yet: the cookie has no change event.
  expect(document.getElementById("optional-google-analytics")).not.toBeNull();
  fireEvent(window, new Event("focus"));
  expectCollectorsStopped();
});

it("stops the collectors within a minute of a Decline elsewhere, with no focus change", async () => {
  // waitFor polls with setInterval, so the timer is observed, not faked.
  const timers = vi.spyOn(window, "setInterval");
  await showCollecting();
  const polls = timers.mock.calls.filter(([, delay]) => delay === 60_000);
  timers.mockRestore();
  const poll = polls.at(-1)?.[0];
  expect(poll).toBeTypeOf("function");
  declineOnAnotherSite();
  expect(document.getElementById("optional-google-analytics")).not.toBeNull();
  act(() => {
    if (typeof poll === "function") poll();
  });
  expectCollectorsStopped();
});

it("does not start again on the next page after a Decline elsewhere", async () => {
  await showCollecting();
  declineOnAnotherSite();
  fireEvent(window, new Event("focus"));
  expectCollectorsStopped();
  state.pathname = "/sources";
  cleanup();
  show();
  await waitFor(() => expect(screen.getByText("Content")).toBeTruthy());
  expect(posthog.init).toHaveBeenCalledTimes(1);
  expect(document.getElementById("optional-google-analytics")).toBeNull();
});

it("stops the collectors on Decline even when the browser refuses to store the choice", async () => {
  await showCollecting();
  // Storage is full or blocked from here on: the stored Accept cannot be replaced.
  const setItem = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(() => {
      throw new Error("blocked");
    });
  const writeCookie = Object.getOwnPropertyDescriptor(
    Document.prototype,
    "cookie"
  )?.set;
  const cookie = vi
    .spyOn(document, "cookie", "set")
    .mockImplementation((value) => {
      if (value.startsWith(`${CONSENT_COOKIE}=`)) throw new Error("blocked");
      // Every other cookie write (the collectors' clean-up) goes through.
      writeCookie?.call(document, value);
    });
  openChoices();
  fireEvent.click(screen.getByRole("button", { name: "Decline" }));
  setItem.mockRestore();
  cookie.mockRestore();
  // The stored record still says Accept; the Decline holds for this page.
  expect(localStorage.getItem(CONSENT_KEY)).toContain('"accepted"');
  expectCollectorsStopped();
});

it("writes no consent cookie on Elections, which sets no cookie of its own", () => {
  show();
  openChoices();
  fireEvent.click(screen.getByRole("button", { name: "Accept" }));
  expect(readConsent()).toBe("accepted");
  expect(document.cookie).not.toContain(CONSENT_COOKIE);
  expect(localStorage.getItem(CONSENT_KEY)).not.toBeNull();
  cleanup();
  // Another public app does write the shared cookie.
  render(
    <PostHogProvider app="signal">
      <PrivacyChoicesButton />
    </PostHogProvider>
  );
  openChoices();
  fireEvent.click(screen.getByRole("button", { name: "Decline" }));
  expect(document.cookie).toContain(`${CONSENT_COOKIE}=`);
});

const USER = "0b8f5c2e-6d1a-4f3b-9c7e-2a4d8e1f5b60";
it("identifies with only the opaque Barrels user ID when analytics is accepted", async () => {
  accept();
  await startAnalytics(config);
  identifyUser("person@example.test");
  identifyUser("Jane Doe");
  expect(posthog.identify).not.toHaveBeenCalled();
  identifyUser(USER);
  identifyUser(USER);
  expect(posthog.identify).toHaveBeenCalledTimes(1);
  expect(posthog.identify).toHaveBeenCalledWith(USER);
});
it("identifies nothing when analytics is denied or has not started", async () => {
  await startAnalytics(config);
  identifyUser(USER);
  expect(posthog.identify).not.toHaveBeenCalled();
  accept();
  Object.defineProperty(navigator, "globalPrivacyControl", {
    value: true,
    configurable: true,
  });
  await startAnalytics(config);
  identifyUser(USER);
  expect(posthog.identify).not.toHaveBeenCalled();
});
it("sends anonymous events without a person profile and identified ones with it, never an email or name", async () => {
  accept();
  await startAnalytics(config);
  const event = (distinct: string) => ({
    uuid: "u",
    event: "csv_download_clicked",
    properties: {
      reviewed: {},
      token: "public",
      distinct_id: distinct,
      email: "person@example.test",
      $set: { name: "Jane Doe", email: "person@example.test" },
    },
  });
  expect(filterAnalyticsEvent(event("anon"))?.properties).toMatchObject({
    $process_person_profile: false,
  });
  identifyUser(USER);
  const identified = filterAnalyticsEvent(event(USER));
  expect(identified?.properties).toMatchObject({
    distinct_id: USER,
    $process_person_profile: true,
  });
  const text = JSON.stringify(identified);
  expect(text).not.toContain("example");
  expect(text).not.toContain("Jane");
  const link = filterAnalyticsEvent({
    uuid: "i",
    event: "$identify",
    properties: {
      token: "public",
      distinct_id: USER,
      $anon_distinct_id: "anon",
      $set: { email: "person@example.test" },
    },
  });
  expect(link?.properties).toMatchObject({ distinct_id: USER });
  expect(JSON.stringify(link)).not.toContain("example");
  expect(
    filterAnalyticsEvent({
      uuid: "j",
      event: "$identify",
      properties: { token: "public", distinct_id: "someone-else" },
    })
  ).toBeNull();
});
it("resets the identity at sign-out and when consent is withdrawn", async () => {
  accept();
  await startAnalytics(config);
  identifyUser(USER);
  posthog.get_property.mockReturnValue("identified");
  resetIdentity();
  expect(posthog.reset).toHaveBeenCalledTimes(1);
  posthog.reset.mockClear();
  posthog.get_property.mockReturnValue("anonymous");
  resetIdentity();
  expect(posthog.reset).not.toHaveBeenCalled();
  identifyUser(USER);
  // Leaving the public pages keeps an accepting person's id and opts out no tab.
  posthog.opt_out_capturing.mockClear();
  localStorage.setItem("ph_test", "identifier");
  stopAnalytics();
  expect(posthog.reset).not.toHaveBeenCalled();
  expect(posthog.opt_out_capturing).not.toHaveBeenCalled();
  expect(localStorage.getItem("ph_test")).toBe("identifier");
  await startAnalytics(config);
  identifyUser(USER);
  localStorage.setItem(
    CONSENT_KEY,
    JSON.stringify({ value: "declined", expires: Date.now() + CONSENT_MS })
  );
  stopAnalytics();
  expect(posthog.reset).toHaveBeenCalled();
  expect(localStorage.getItem("ph_test")).toBeNull();
  expect(
    filterAnalyticsEvent({
      uuid: "k",
      event: "csv_download_clicked",
      properties: { reviewed: {}, distinct_id: USER },
    })
  ).toBeNull();
});
it("the provider identifies a signed-in person and resets once they sign out", async () => {
  accept();
  const mount = (userId: string | null) => (
    <PostHogProvider app="elections" userId={userId}>
      Content
    </PostHogProvider>
  );
  const view = render(mount(USER));
  await waitFor(() => expect(posthog.identify).toHaveBeenCalledWith(USER));
  posthog.get_property.mockReturnValue("identified");
  view.rerender(mount(null));
  await waitFor(() => expect(posthog.reset).toHaveBeenCalled());
});
it("resets a persisted identity of another person before identifying the new one", async () => {
  accept();
  await startAnalytics(config);
  posthog.get_property.mockReturnValue("identified");
  posthog.get_distinct_id.mockReturnValue(
    "7c1d9a4e-2b3f-4a5c-8d6e-1f0a9b8c7d6e"
  );
  identifyUser(USER);
  expect(posthog.reset).toHaveBeenCalledTimes(1);
  expect(posthog.reset.mock.invocationCallOrder[0]).toBeLessThan(
    posthog.identify.mock.invocationCallOrder[0] ?? 0
  );
  expect(posthog.identify).toHaveBeenCalledWith(USER);
});

const anonymous = (event: string, properties: Record<string, unknown>) => ({
  uuid: "c",
  event,
  properties: {
    token: "public",
    distinct_id: "$posthog_cookieless",
    $cookieless_mode: true,
    $raw_user_agent: "Browser/1.0",
    $timezone: "America/Grenada",
    $current_url: "https://events.barrels.gd/events/secret?token=abc",
    $referrer: "https://example.test/x",
    ...properties,
  },
});

it("counts a person who declined with no id, no path and no referrer", async () => {
  await startCounting(config);
  capturePage("/results", "results");
  const out = filterAnalyticsEvent(
    anonymous("$pageview", { reviewed: { section: "results" } })
  );
  expect(out?.properties).toMatchObject({
    $cookieless_mode: true,
    $current_url: "http://localhost:3007/results",
    $raw_user_agent: "Browser/1.0",
    distinct_id: "$posthog_cookieless",
    $process_person_profile: false,
  });
  expect(JSON.stringify(out)).not.toContain("secret");
  expect(out?.properties).not.toHaveProperty("$referrer");
  for (const name of ["csv_download_clicked", "$identify", "$opt_in"])
    expect(filterAnalyticsEvent(anonymous(name, { reviewed: {} }))).toBeNull();
  expect(document.getElementById("optional-google-analytics")).toBeNull();
});

it("does not count the same page again when the person then accepts", async () => {
  await startCounting(config);
  capturePage("/results", "results");
  accept();
  await startAnalytics(config);
  capturePage("/results", "results");
  const sent = (name: string) =>
    posthog.capture.mock.calls.filter(([event]) => event === name);
  expect(sent("$pageview")).toHaveLength(1);
  // PostHog has the page already; Google, which had not, gets it now.
  expect(sent("page_viewed")).toHaveLength(1);
  expect(
    JSON.stringify(window.dataLayer?.map((c) => Array.from(c as never)))
  ).toContain('"page_view"');
  expect(posthog.opt_in_capturing).toHaveBeenCalled();
});

it.each([
  ["GD", "accepted"],
  ["FR", "declined"],
])(
  "asks Cloudflare for the country of a static site (%s)",
  async (loc, choice) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(`h=x\nloc=${loc}\n`)))
    );
    render(
      <PostHogProvider app="signal" detectRegion>
        Story
      </PostHogProvider>
    );
    await waitFor(() => expect(posthog.capture).toHaveBeenCalled());
    await waitFor(() => expect(readConsent()).toBe(choice));
    const [used, unused] =
      choice === "accepted"
        ? [posthog.opt_in_capturing, posthog.opt_out_capturing]
        : [posthog.opt_out_capturing, posthog.opt_in_capturing];
    expect(used).toHaveBeenCalled();
    expect(unused).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  }
);

it("only counts a signed-in account of unknown age, even after an Accept", async () => {
  state.pathname = "/";
  accept();
  render(
    <PostHogProvider app="events" countOnly regionDefault="accepted">
      Events
    </PostHogProvider>
  );
  await waitFor(() => expect(posthog.capture).toHaveBeenCalled());
  expect(posthog.opt_out_capturing).toHaveBeenCalled();
  expect(posthog.opt_in_capturing).not.toHaveBeenCalled();
  expect(posthog.identify).not.toHaveBeenCalled();
  expect(document.getElementById("optional-google-analytics")).toBeNull();
  // Named actions stay unsent.
  captureEvent("external_destination_clicked", { destination: "other" });
  expect(posthog.capture.mock.calls.map(([event]) => event)).not.toContain(
    "external_destination_clicked"
  );
});

it("stays declined when the country cannot be looked up", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("offline")))
  );
  render(
    <PostHogProvider app="signal" detectRegion>
      Story
    </PostHogProvider>
  );
  await waitFor(() => expect(posthog.capture).toHaveBeenCalled());
  expect(readConsent()).toBe("declined");
  expect(posthog.opt_in_capturing).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it("clears a stored identifier on a Decline made on a member page", () => {
  state.pathname = "/me";
  localStorage.setItem("ph_test", "identifier");
  render(
    <PostHogProvider app="events" regionDefault="accepted">
      Member
    </PostHogProvider>
  );
  // No choice yet: what an accepted public page stored stays.
  expect(localStorage.getItem("ph_test")).toBe("identifier");
  act(() => {
    saveConsent("declined");
  });
  expect(localStorage.getItem("ph_test")).toBeNull();
  expect(posthog.capture).not.toHaveBeenCalled();
});

it("keeps the opt-in after a sign-out resets the identity", async () => {
  accept();
  await startAnalytics(config);
  posthog.get_property.mockReturnValue("identified");
  posthog.opt_in_capturing.mockClear();
  resetIdentity();
  expect(posthog.reset).toHaveBeenCalled();
  expect(posthog.opt_in_capturing).toHaveBeenCalled();
});
