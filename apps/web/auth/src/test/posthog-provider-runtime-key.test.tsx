// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://events.barrels.gd/"}
import { PostHogProvider } from "@barrelsgd/ui/components/posthog-provider";
import { CONSENT_KEY, CONSENT_MS } from "@barrelsgd/ui/lib/analytics-policy";
import { stopAnalytics } from "@barrelsgd/ui/lib/analytics-runtime";
import { publicEnvScript } from "@barrelsgd/ui/lib/public-env";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * #2637: web images are built once without the PostHog project key and
 * re-tagged for each environment, so the consent prompt has to take the key
 * from the app's own server at run time (`/runtime-env.js`). These tests use
 * the real catalogue policy and the real `/runtime-env.js` body.
 */
const state = vi.hoisted(() => ({ pathname: "/" }));
const posthog = vi.hoisted(() => ({
  __loaded: false,
  init: vi.fn(),
  capture: vi.fn(),
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
  reset: vi.fn(),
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

const KEY = "phc_test_project_key_01";
const PUBLIC_ENV_GLOBAL = "__BARRELS_PUBLIC_ENV__";

const SCRIPT_VALUES = /Object\.freeze\((\{.*?\})\);window\.dispatchEvent/u;

/** Loads the values of the script body the server sends for this environment. */
function serveRuntimeEnv(source: Record<string, string | undefined>) {
  const values = SCRIPT_VALUES.exec(publicEnvScript(source))?.[1];
  expect(values).toBeDefined();
  Object.assign(window, {
    [PUBLIC_ENV_GLOBAL]: Object.freeze(JSON.parse(values ?? "{}")),
  });
}
function accept() {
  localStorage.setItem(
    CONSENT_KEY,
    JSON.stringify({ value: "accepted", expires: Date.now() + CONSENT_MS })
  );
}
function mount() {
  return render(
    <PostHogProvider app="events" privacyHref="/privacy">
      <p>Discovery</p>
    </PostHogProvider>
  );
}

beforeEach(() => {
  stopAnalytics();
  localStorage.clear();
  vi.clearAllMocks();
  posthog.__loaded = false;
  posthog.init.mockImplementation(() => {
    posthog.__loaded = true;
  });
  state.pathname = "/";
  Reflect.deleteProperty(window, PUBLIC_ENV_GLOBAL);
  Object.defineProperty(navigator, "globalPrivacyControl", {
    value: false,
    configurable: true,
  });
});
afterEach(cleanup);

it("starts PostHog after consent with the key the server supplies at run time", async () => {
  // The production deploy today: a key, and no host variable.
  serveRuntimeEnv({
    NEXT_PUBLIC_POSTHOG_KEY: KEY,
    NEXT_PUBLIC_POSTHOG_HOST: "",
    NEXT_PUBLIC_RELEASE: "v-test",
  });
  accept();
  mount();
  await waitFor(() => expect(posthog.init).toHaveBeenCalledTimes(1));
  expect(posthog.init).toHaveBeenCalledWith(
    KEY,
    expect.objectContaining({
      api_host: "https://us.i.posthog.com",
      autocapture: false,
      disable_session_recording: true,
      person_profiles: "identified_only",
    })
  );
  await waitFor(() =>
    expect(posthog.capture).toHaveBeenCalledWith("page_viewed", {
      reviewed: { section: "home" },
    })
  );
});

it("only counts the page before the visitor accepts", async () => {
  serveRuntimeEnv({ NEXT_PUBLIC_POSTHOG_KEY: KEY });
  mount();
  // The prompt asks 0.6 s after the first interaction, inside the default wait.
  fireEvent.pointerDown(document.body);
  expect(await screen.findByRole("button", { name: "Accept" })).toBeTruthy();
  await waitFor(() =>
    expect(posthog.capture).toHaveBeenCalledWith("$pageview", {
      reviewed: { section: "home" },
    })
  );
  expect(posthog.init).toHaveBeenCalledWith(
    KEY,
    expect.objectContaining({ cookieless_mode: "on_reject" })
  );
  expect(posthog.opt_in_capturing).not.toHaveBeenCalled();
  expect(posthog.opt_out_capturing).toHaveBeenCalled();
  expect(document.getElementById("optional-google-analytics")).toBeNull();
});

it("does not start PostHog when the server supplies no key", async () => {
  serveRuntimeEnv({ NEXT_PUBLIC_RELEASE: "v-test" });
  accept();
  mount();
  // Google Analytics still starts: PostHog is the only thing missing.
  await waitFor(() =>
    expect(document.getElementById("optional-google-analytics")).not.toBeNull()
  );
  expect(posthog.init).not.toHaveBeenCalled();
});

it("never publishes or uses a key without the public project-key prefix", async () => {
  // A personal API key put in the variable by mistake.
  const personal = "phx_test_personal_key_01";
  expect(publicEnvScript({ NEXT_PUBLIC_POSTHOG_KEY: personal })).not.toContain(
    personal
  );
  serveRuntimeEnv({ NEXT_PUBLIC_POSTHOG_KEY: personal });
  accept();
  mount();
  await waitFor(() =>
    expect(document.getElementById("optional-google-analytics")).not.toBeNull()
  );
  expect(posthog.init).not.toHaveBeenCalled();
});

it("keeps private Events routes out even with a key and consent", async () => {
  serveRuntimeEnv({ NEXT_PUBLIC_POSTHOG_KEY: KEY });
  accept();
  state.pathname = "/dash/events/private";
  mount();
  expect(await screen.findByText("Discovery")).toBeTruthy();
  expect(posthog.init).not.toHaveBeenCalled();
  expect(document.getElementById("optional-google-analytics")).toBeNull();
});
