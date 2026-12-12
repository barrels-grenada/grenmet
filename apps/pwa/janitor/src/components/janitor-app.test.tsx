// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JanitorApp } from "@/components/janitor-app";
import { SESSION_STORAGE_KEY } from "@/lib/session";
import { countCalls, json, loginBody, routeFetch } from "@/test/janitor-fetch";

const env = vi.hoisted(() => ({
  SITE_URL: "https://janitor.barrels.gd",
  API_URL: "https://api.example.test" as string | null,
}));
vi.mock("@/env", () => ({ env }));

const REFRESH = "POST /api/v1/auth/sessions/refresh";
const LOGOUT = "POST /api/v1/auth/sessions/logout";
const AUTH_START = "POST /api/v1/auth/apps/janitor/email-code/start";
const AUTH_VERIFY = "POST /api/v1/auth/apps/janitor/email-code/verify";

// Cleaners never read an issue number; those stay in code comments.
const RE_ISSUE_NUMBER = /#\d/u;
const RE_ASK_YOUR_SUPERVISOR = /Ask your supervisor/u;
const RE_NOT_CONNECTED = /not connected to its service/u;
const RE_AUTHENTICATOR = /Authenticator code/u;
const RE_AUTHENTICATOR_PROMPT = /6-digit code from your authenticator app/u;
const RE_SESSION_ENDED = /session has ended/u;

async function signIn() {
  fireEvent.change(await screen.findByLabelText("Email"), {
    target: { value: "cleaner@example.test" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send code" }));
  fireEvent.change(await screen.findByLabelText("Code from the email"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

beforeEach(() => {
  env.API_URL = "https://api.example.test";
  window.sessionStorage.clear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe("Janitor sign-in", () => {
  it("asks for the authenticator code, and focuses it, when the server says it is missing", async () => {
    routeFetch({
      [AUTH_START]: () => json(200, { ok: true }),
      [AUTH_VERIFY]: () =>
        json(400, {
          detail: "Two-factor authentication code required or invalid",
        }),
    });
    render(<JanitorApp />);
    await signIn();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      RE_AUTHENTICATOR_PROMPT
    );
    expect(screen.getByLabelText(RE_AUTHENTICATOR)).toHaveFocus();
  });

  it("sends the authenticator code with the emailed code when one is typed", async () => {
    const spy = routeFetch({
      [AUTH_START]: () => json(200, { ok: true }),
      [AUTH_VERIFY]: () => json(200, loginBody({ sessionToken: "s-9" })),
    });
    render(<JanitorApp />);
    fireEvent.change(await screen.findByLabelText("Email"), {
      target: { value: "cleaner@example.test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send code" }));
    fireEvent.change(await screen.findByLabelText("Code from the email"), {
      target: { value: "123456" },
    });
    fireEvent.change(screen.getByLabelText(RE_AUTHENTICATOR), {
      target: { value: "654321" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(
      await screen.findByRole("heading", { name: "Today" })
    ).toBeInTheDocument();
    const verify = spy.mock.calls.find(([request]) =>
      request.url.endsWith("/apps/janitor/email-code/verify")
    )?.[0];
    expect(await verify?.clone().json()).toEqual({
      email: "cleaner@example.test",
      code: "123456",
      totp_code: "654321",
    });
  });

  it("signs in with an emailed code and opens Today, storing only the session token", async () => {
    const spy = routeFetch({
      [AUTH_START]: () => json(200, { ok: true }),
      [AUTH_VERIFY]: () => json(200, loginBody({ sessionToken: "s-9" })),
    });
    render(<JanitorApp />);
    expect(
      await screen.findByRole("heading", { name: "Sign in to Janitor" })
    ).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();

    await signIn();

    expect(
      await screen.findByRole("heading", { name: "Today" })
    ).toBeInTheDocument();
    expect(countCalls(spy, AUTH_START)).toBe(1);
    expect(countCalls(spy, AUTH_VERIFY)).toBe(1);
    const verify = spy.mock.calls.find(([request]) =>
      request.url.endsWith("/apps/janitor/email-code/verify")
    )?.[0];
    expect(await verify?.clone().json()).toEqual({
      email: "cleaner@example.test",
      code: "123456",
    });
    expect(window.sessionStorage.getItem(SESSION_STORAGE_KEY)).toBe("s-9");
    expect(window.sessionStorage.length).toBe(1);
    // The one localStorage exception: the install hint's own visit record
    // (packages/pwa-kit, "Install hint"), never the session or the person.
    // The hint records its visit in an effect after Today paints, which can land
    // a tick after the heading is found on a busy machine: wait for it.
    await waitFor(() =>
      expect(Object.keys(window.localStorage)).toEqual([
        "pwa-kit.install.janitor",
      ])
    );
    expect(
      window.localStorage.getItem("pwa-kit.install.janitor")
    ).not.toContain("cleaner");
    expect("indexedDB" in window).toBe(false);
  });

  it("says plainly when the account has no Janitor access", async () => {
    routeFetch({
      [AUTH_START]: () => json(200, { ok: true }),
      [AUTH_VERIFY]: () =>
        json(403, { detail: "Ask the team to give you access to this app." }),
    });
    render(<JanitorApp />);

    await signIn();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      RE_ASK_YOUR_SUPERVISOR
    );
    expect(window.sessionStorage.length).toBe(0);
  });

  it("calls nothing when the build has no API address", async () => {
    env.API_URL = null;
    const spy = routeFetch({});
    render(<JanitorApp />);

    expect(await screen.findByText(RE_NOT_CONNECTED)).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("Janitor Today", () => {
  it("asks for today's shifts and visits once signed in, with no issue numbers on screen", async () => {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    const spy = routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
      "GET /api/v1/janitorial/me/shift-assignments": () => json(200, []),
      "GET /api/v1/janitorial/me/visits": () => json(200, []),
    });
    render(<JanitorApp />);

    expect(await screen.findByText("No shift today")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(RE_ISSUE_NUMBER);
    expect(countCalls(spy, REFRESH)).toBe(1);
    expect(countCalls(spy, "GET /api/v1/janitorial/me/shift-assignments")).toBe(
      1
    );
  });
});

describe("Janitor Me", () => {
  it("shows who is signed in, lists what is coming, and signs out", async () => {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    const spy = routeFetch({
      [REFRESH]: () => json(200, loginBody({ sessionToken: "s-2" })),
      [LOGOUT]: () => new Response(null, { status: 204 }),
    });
    render(<JanitorApp />);

    const meTab = await screen.findByRole("button", { name: "Me" });
    expect(
      screen.getByRole("button", { name: "Today" }).getAttribute("aria-current")
    ).toBe("page");
    fireEvent.click(meTab);

    expect(meTab.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { name: "Me" })).toBeInTheDocument();
    expect(screen.getByText("Test Cleaner")).toBeInTheDocument();
    expect(screen.getByText("cleaner@example.test")).toBeInTheDocument();
    // The shared Me tab (packages/pwa-kit) is on screen: the
    // sections, with no payslip section for a contractor cleaner.
    // Clock-in is hidden until cleaners have one of their own (#2892): the HR
    // clock would refuse them.
    expect(
      screen.queryByRole("region", { name: "Clock in or out" })
    ).toBeNull();
    expect(
      screen.getByRole("region", { name: "My roster" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Payslips" })).toBeNull();
    expect(document.body.textContent).not.toMatch(RE_ISSUE_NUMBER);

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(
      await screen.findByRole("heading", { name: "Sign in to Janitor" })
    ).toBeInTheDocument();
    expect(countCalls(spy, LOGOUT)).toBe(1);
    expect(window.sessionStorage.length).toBe(0);
    expect(screen.queryByRole("button", { name: "Me" })).toBeNull();
  });

  it("returns to sign-in with a notice when the kept session was ended", async () => {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    routeFetch({ [REFRESH]: () => json(401, { detail: "no" }) });
    render(<JanitorApp />);

    expect(
      await screen.findByRole("heading", { name: "Sign in to Janitor" })
    ).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(RE_SESSION_ENDED);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("offers a retry when there is no signal while resuming", async () => {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, "s-1");
    let offline = true;
    routeFetch({
      [REFRESH]: () =>
        offline
          ? Promise.reject(new TypeError("offline"))
          : json(200, loginBody({ sessionToken: "s-3" })),
    });
    render(<JanitorApp />);

    expect(await screen.findByRole("alert")).toHaveTextContent("No connection");
    offline = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(
      await screen.findByRole("heading", { name: "Today" })
    ).toBeInTheDocument();
  });
});
