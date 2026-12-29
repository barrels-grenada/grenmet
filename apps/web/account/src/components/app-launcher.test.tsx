// The launcher lives in @barrelsgd/ui. Its tests run here because this app
// already has the jsdom and Testing Library setup; packages/ui has neither.
import { AppLauncher } from "@barrelsgd/ui/components/app-launcher";
import type { LauncherUrls } from "@barrelsgd/ui/lib/app-launcher";
import {
  buildLauncherGroups,
  fallbackLauncherGroups,
} from "@barrelsgd/ui/lib/app-launcher";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

const URLS: LauncherUrls = {
  account: "/",
  "barrels-admin": "https://admin.test",
  bookings: "https://bookings.test",
  cap: "https://cap.test",
  events: "https://events.test",
  mbia: "https://mbia.test",
  printix: "https://printix.test",
};

function keys(groups: ReturnType<typeof buildLauncherGroups>, id: string) {
  return groups.find((g) => g.id === id)?.tiles.map((t) => t.key) ?? [];
}

describe("buildLauncherGroups", () => {
  it("puts Account first, joined apps next and unjoined public apps under More", () => {
    const groups = buildLauncherGroups(
      [
        { joined: true, key: "events" },
        { joined: false, key: "bookings" },
      ],
      URLS
    );
    expect(keys(groups, "your-apps")).toEqual(["account", "events"]);
    expect(keys(groups, "more-apps")).toEqual(["bookings", "mbia"]);
  });

  it("never shows staff apps to a customer", () => {
    const groups = buildLauncherGroups(
      [
        { joined: false, key: "barrels-admin" },
        { joined: false, key: "cap" },
      ],
      URLS
    );
    const all = groups.flatMap((g) => g.tiles.map((t) => t.key));
    expect(all).not.toContain("barrels-admin");
    expect(all).not.toContain("cap");
  });

  it("shows a staff app the person can use, under Your apps", () => {
    const groups = buildLauncherGroups([{ joined: true, key: "cap" }], URLS);
    expect(keys(groups, "your-apps")).toEqual(["account", "cap"]);
  });

  it("shows the airport website once, under Your apps for someone who joined it", () => {
    const groups = buildLauncherGroups([{ joined: true, key: "mbia" }], URLS);
    expect(keys(groups, "your-apps")).toEqual(["account", "mbia"]);
    expect(keys(groups, "more-apps")).not.toContain("mbia");
  });

  it("shows a joined staff app the store hides", () => {
    const groups = buildLauncherGroups(
      [{ joined: true, key: "barrels-admin" }],
      URLS
    );
    expect(keys(groups, "your-apps")).toEqual(["account", "barrels-admin"]);
  });

  it("skips apps with no address", () => {
    const groups = buildLauncherGroups([{ joined: true, key: "hr" }], URLS);
    expect(keys(groups, "your-apps")).toEqual(["account"]);
  });

  it("gives the public fallback when the apps could not be read", () => {
    const groups = buildLauncherGroups(null, URLS);
    expect(groups).toEqual(fallbackLauncherGroups(URLS));
    expect(keys(groups, "barrels-apps")).toEqual([
      "account",
      "bookings",
      "events",
    ]);
  });
});

function renderLauncher() {
  render(
    <AppLauncher
      groups={buildLauncherGroups([{ joined: true, key: "events" }], URLS)}
    />
  );
  return screen.getByRole("button", { name: "Barrels apps" });
}

describe("AppLauncher", () => {
  it("is a button that reports expanded state and opens a labelled dialog", async () => {
    const button = renderLauncher();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    await waitFor(() =>
      expect(button.getAttribute("aria-expanded")).toBe("true")
    );
    expect(screen.getByRole("dialog", { name: "Barrels apps" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Your apps" })).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "More from Barrels" })
    ).toBeTruthy();
  });

  it("moves focus into the panel when it opens", async () => {
    fireEvent.click(renderLauncher());
    const dialog = await screen.findByRole("dialog", { name: "Barrels apps" });
    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true)
    );
  });

  it("renders every tile as a link with its label", async () => {
    fireEvent.click(renderLauncher());
    const account = await screen.findByRole("link", { name: "Account" });
    expect(account.getAttribute("href")).toBe("/");
    expect(
      screen.getByRole("link", { name: "Events" }).getAttribute("href")
    ).toBe("https://events.test");
  });

  it("moves focus with the arrow keys", async () => {
    fireEvent.click(renderLauncher());
    const account = await screen.findByRole("link", { name: "Account" });
    account.focus();
    fireEvent.keyDown(account, { key: "ArrowRight" });
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Events" })
    );
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(account);
    fireEvent.keyDown(account, { key: "ArrowDown" });
    expect(document.activeElement).toBe(
      screen.getByRole("link", { name: "Airport" })
    );
  });

  it("closes on Escape and returns focus to the button", async () => {
    const button = renderLauncher();
    button.focus();
    fireEvent.click(button);
    await screen.findByRole("dialog");
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });
});
