// @vitest-environment jsdom
import type { SecuritySessionPublic } from "@barrelsgd/api-client";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSecurity, revokeSecuritySession } from "../actions";
import { SessionsList } from "./sessions-list";

vi.mock("../actions", () => ({
  loadSecurity: vi.fn(),
  revokeSecuritySession: vi.fn(),
}));

const SIGN_OUT_CHROME = /^Sign out Chrome on Windows/u;
const SIGN_OUT_SAFARI = /^Sign out Safari on iOS/u;
const ANOTHER_ACCOUNT = /another account is signed in now/u;
const NOTHING_ENDED = /^Nothing was signed out/u;
const NOT_POSSIBLE =
  /isn't possible at the moment\. Try again in a few minutes/u;
const NOT_SIGNED_OUT = /couldn't be signed out/u;
const STAFF_APPS_TOO = /its other staff apps are signed out too/u;
const LAST_ACTIVE_TWO = /Last active 2 minutes ago/u;

const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1";

function session(
  id: string,
  userAgent: string,
  lastUsed: string,
  ip = "203.0.113.7"
): SecuritySessionPublic {
  return {
    id,
    app_name: "auth",
    client_type: "web",
    current_sign_in: false,
    user_agent: userAgent,
    ip_address: ip,
    last_used_at: lastUsed,
    expires_at: "2026-10-01T00:00:00Z",
  };
}

const sessions = [
  session("other", SAFARI_IPHONE, "2026-09-22T10:00:00Z"),
  session("current", CHROME_WINDOWS, "2026-09-23T10:00:00Z"),
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SessionsList", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadSecurity).mockRejectedValue(new Error("not asked"));
  });

  it("says that a staff app ends its sign-in, and drops what went with it", async () => {
    const three = [
      ...sessions,
      session("same-sign-in", SAFARI_IPHONE, "2026-09-22T09:00:00Z"),
    ];
    // The second one was ended with the first, so it is not found any more.
    vi.mocked(revokeSecuritySession)
      .mockResolvedValueOnce({ status: "ok" })
      .mockRejectedValueOnce(new Error("Session not found"));
    vi.mocked(loadSecurity).mockResolvedValue({
      sessions: [sessions[1]],
    } as never);
    render(
      <SessionsList account="ann" currentSessionId="current" sessions={three} />
    );
    expect(screen.getByText(STAFF_APPS_TOO)).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Sign out the other 2 devices" })
    );

    expect(
      await screen.findByText("Other devices signed out.")
    ).toBeInTheDocument();
    expect(screen.queryByText("Safari on iOS")).toBeNull();
  });

  it.each([
    ["one device", SIGN_OUT_SAFARI],
    ["the other devices", "Sign out the other 1 device"],
  ])(
    "does not say that %s was signed out when it renewed its sign-in",
    async (_what, name) => {
      vi.mocked(revokeSecuritySession).mockRejectedValue(
        new Error("Session not found")
      );
      vi.mocked(loadSecurity).mockResolvedValue({
        sessions: [
          sessions[1],
          session("renewed", SAFARI_IPHONE, "2026-09-23T10:01:00Z"),
        ],
      } as never);
      render(
        <SessionsList
          account="ann"
          currentSessionId="current"
          sessions={sessions}
        />
      );
      fireEvent.click(screen.getByRole("button", { name }));

      expect(await screen.findByText(NOT_SIGNED_OUT)).toBeInTheDocument();
      // The new one is listed, so that it can be signed out.
      expect(
        screen.getByRole("button", { name: SIGN_OUT_SAFARI })
      ).toBeEnabled();
    }
  );

  it("puts this device first and does not offer to revoke it", () => {
    render(
      <SessionsList
        account="ann"
        currentSessionId="current"
        sessions={sessions}
      />
    );
    const items = screen.getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Chrome on Windows");
    expect(items[0]).toHaveTextContent("This device");
    expect(screen.queryByRole("button", { name: SIGN_OUT_CHROME })).toBeNull();
    expect(items[1]).toHaveTextContent("Safari on iOS");
  });

  it("counts every app of this browser's sign-in as this device", async () => {
    const hr = {
      ...session("hr", CHROME_WINDOWS, "2026-09-23T11:00:00Z"),
      app_name: "hr",
      current_sign_in: true,
    };
    vi.mocked(revokeSecuritySession).mockResolvedValue({ status: "ok" });
    render(
      <SessionsList
        account="ann"
        currentSessionId="current"
        sessions={[hr, ...sessions]}
      />
    );
    expect(screen.getAllByText("This device")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: SIGN_OUT_CHROME })).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Sign out the other 1 device" })
    );
    expect(await screen.findByText("Device signed out.")).toBeInTheDocument();
    expect(vi.mocked(revokeSecuritySession).mock.calls).toEqual([
      ["other", "ann"],
    ]);
  });

  describe("a page that was loaded before the API marked this browser's sign-in", () => {
    const hr = session("hr", CHROME_WINDOWS, "2026-09-23T11:00:00Z");
    const unmarked = [hr, ...sessions].map(
      ({ current_sign_in: _mark, ...item }) => item
    );
    const press = (name: string | RegExp) => {
      render(
        <SessionsList
          account="ann"
          currentSessionId="current"
          sessions={unmarked}
        />
      );
      fireEvent.click(screen.getByRole("button", { name }));
    };
    beforeEach(() => {
      vi.mocked(revokeSecuritySession).mockResolvedValue({ status: "ok" });
      vi.mocked(loadSecurity).mockResolvedValue({
        sessions: [{ ...hr, current_sign_in: true }, ...sessions],
      } as never);
    });

    it("reads the list again and ends only the other devices", async () => {
      press("Sign out the other 2 devices");
      await waitFor(() =>
        expect(vi.mocked(revokeSecuritySession).mock.calls).toEqual([
          ["other", "ann"],
        ])
      );
      expect(await screen.findByText("Device signed out.")).toBeVisible();
      expect(screen.getAllByText("This device")).toHaveLength(2);
    });

    it("does not end an app of this browser that it offered before", async () => {
      press(SIGN_OUT_CHROME);
      expect(await screen.findByText(NOTHING_ENDED)).toBeVisible();
      expect(revokeSecuritySession).not.toHaveBeenCalled();
    });

    it("ends nothing when the list cannot be read", async () => {
      vi.mocked(loadSecurity).mockRejectedValue(new Error("no connection"));
      press("Sign out the other 2 devices");
      expect(await screen.findByText(NOTHING_ENDED)).toBeVisible();
      expect(revokeSecuritySession).not.toHaveBeenCalled();
    });

    it.each([
      ["the other devices", "Sign out the other 2 devices"],
      ["one device", SIGN_OUT_SAFARI],
    ])("does not end %s while the API has no marks", async (_what, name) => {
      vi.mocked(loadSecurity).mockResolvedValue({
        sessions: unmarked,
      } as never);
      press(name);
      expect(await screen.findByText(NOT_POSSIBLE)).toBeVisible();
      expect(screen.queryByText(STAFF_APPS_TOO)).toBeNull();
      expect(revokeSecuritySession).not.toHaveBeenCalled();
    });
  });

  it("stops, and reads nothing, when somebody else is signed in by now", async () => {
    const three = [
      ...sessions,
      session("third", SAFARI_IPHONE, "2026-09-22T09:00:00Z"),
    ];
    vi.mocked(revokeSecuritySession).mockResolvedValue({
      message: "Nothing was changed: another account is signed in now.",
      status: "error",
      unchanged: true,
    });
    render(
      <SessionsList account="ann" currentSessionId="current" sessions={three} />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out the other 2 devices" })
    );
    expect(await screen.findByText(ANOTHER_ACCOUNT)).toBeInTheDocument();
    expect(revokeSecuritySession).toHaveBeenCalledTimes(1);
    expect(loadSecurity).not.toHaveBeenCalled();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("reads the list again for the account of the page only", async () => {
    vi.mocked(revokeSecuritySession).mockResolvedValue({ status: "ok" });
    render(
      <SessionsList
        account="ann"
        currentSessionId="current"
        sessions={sessions}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: SIGN_OUT_SAFARI }));
    await waitFor(() => expect(loadSecurity).toHaveBeenCalledWith("ann"));
  });

  it("removes a session once it is signed out", async () => {
    vi.mocked(revokeSecuritySession).mockResolvedValue({ status: "ok" });
    render(
      <SessionsList
        account="ann"
        currentSessionId="current"
        sessions={sessions}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: SIGN_OUT_SAFARI }));
    await waitFor(() =>
      expect(screen.queryByText("Safari on iOS")).not.toBeInTheDocument()
    );
    expect(revokeSecuritySession).toHaveBeenCalledWith("other", "ann");
  });

  it("keeps a session that fails to sign out", async () => {
    vi.mocked(revokeSecuritySession).mockRejectedValue(new Error("stale"));
    render(
      <SessionsList
        account="ann"
        currentSessionId="current"
        sessions={sessions}
      />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Sign out the other 1 device" })
    );
    await waitFor(() => expect(revokeSecuritySession).toHaveBeenCalled());
    expect(screen.getByText("Safari on iOS")).toBeInTheDocument();
  });

  it("renders the same server markup whatever the time, so hydration matches", () => {
    const now = vi.spyOn(Date, "now");
    const NOW = Date.parse("2026-09-23T10:01:00Z");

    now.mockReturnValue(NOW);
    const first = renderToString(
      <SessionsList
        account="ann"
        currentSessionId="current"
        sessions={sessions}
      />
    );
    now.mockReturnValue(NOW + 60 * 60_000);
    const later = renderToString(
      <SessionsList
        account="ann"
        currentSessionId="current"
        sessions={sessions}
      />
    );

    expect(later).toBe(first);
    expect(first).not.toContain("Last active");
  });

  it("fills in the relative time once the browser has mounted", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-22T10:02:00Z"));
    render(
      <SessionsList
        account="ann"
        currentSessionId="current"
        sessions={sessions}
      />
    );

    expect(await screen.findByText(LAST_ACTIVE_TWO)).toBeInTheDocument();
  });

  it("gives each sign-out button its own name, even for the same device", () => {
    const twins = [
      session("current", CHROME_WINDOWS, "2026-09-23T10:00:00Z", "10.0.0.1"),
      session("twin-a", CHROME_WINDOWS, "2026-09-22T10:00:00Z", "10.0.0.2"),
      session("twin-b", CHROME_WINDOWS, "2026-09-21T10:00:00Z", "10.0.0.3"),
    ];
    render(
      <SessionsList account="ann" currentSessionId="current" sessions={twins} />
    );

    const names = screen
      .getAllByRole("button", { name: SIGN_OUT_CHROME })
      .map((button) => button.getAttribute("aria-label"));
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
    expect(names[0]).toContain("10.0.0.2");
    expect(names[1]).toContain("10.0.0.3");
  });

  it("names the bulk sign-out by how many other devices it ends", () => {
    const three = [
      ...sessions,
      session("third", CHROME_WINDOWS, "2026-09-20T10:00:00Z"),
    ];
    render(
      <SessionsList account="ann" currentSessionId="current" sessions={three} />
    );

    expect(
      screen.getByRole("button", { name: "Sign out the other 2 devices" })
    ).toBeInTheDocument();
  });
});
