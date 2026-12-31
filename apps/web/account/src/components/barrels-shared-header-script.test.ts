// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { signOutPage } from "@barrelsgd/ui/lib/header-person";
import { beforeEach, describe, expect, it, vi } from "vitest";

const IMPORT = /^import \{[^}]*\} from "[^"]+";/u;
const SCRIPT = readFileSync(
  resolve(process.cwd(), "../barrels/shared-header.mjs"),
  "utf8"
);
const readHeaderPerson = vi.fn();

/**
 * Runs the page's script with its one import handed in directly: jsdom runs no
 * modules, and the test's window is not the one a <script> element sees.
 */
function run() {
  expect(SCRIPT).toMatch(IMPORT);
  const start = new Function(
    "readHeaderPerson",
    "signOutPage",
    "wasSignedIn",
    `"use strict";${SCRIPT.replace(IMPORT, "")}`
  );
  start(readHeaderPerson, signOutPage, () => false);
}

function mount() {
  document.body.innerHTML = `<a id="outside" href="/x">x</a>
    <details class="shared-header-grid"><summary>Apps</summary><a id="inside" href="/y">y</a></details>`;
  run();
  const grid = document.querySelector<HTMLDetailsElement>(
    ".shared-header-grid"
  ) as HTMLDetailsElement;
  grid.open = true;
  return grid;
}

describe("barrels.gd shared header script", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("closes on Escape and returns focus to the button", () => {
    const grid = mount();
    const summary = grid.querySelector("summary") as HTMLElement;
    grid.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })
    );
    expect(grid.open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });

  it("closes on a click outside, not inside", () => {
    const grid = mount();
    (document.getElementById("inside") as HTMLElement).click();
    expect(grid.open).toBe(true);
    (document.getElementById("outside") as HTMLElement).click();
    expect(grid.open).toBe(false);
  });

  it("opens at the top, wherever the list was left", () => {
    const grid = mount();
    const list = document.createElement("ul");
    list.className = "shared-header-grid-list";
    grid.append(list);
    list.scrollTop = 40;
    grid.dispatchEvent(new Event("toggle"));
    expect(list.scrollTop).toBe(0);
  });

  it("closes when focus moves out of the panel, not within it", () => {
    const grid = mount();
    const inside = document.getElementById("inside") as HTMLElement;
    const summary = grid.querySelector("summary") as HTMLElement;
    inside.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: summary })
    );
    expect(grid.open).toBe(true);
    inside.dispatchEvent(
      new FocusEvent("focusout", {
        bubbles: true,
        relatedTarget: document.getElementById("outside"),
      })
    );
    expect(grid.open).toBe(false);
  });
});

describe("barrels.gd signed-in corner", () => {
  const corner = () => document.querySelector(".shared-header-account");
  const signIn = () =>
    document.querySelector<HTMLAnchorElement>(".shared-header-signin");

  function open(answer: unknown) {
    readHeaderPerson.mockReset().mockResolvedValue(answer);
    document.body.innerHTML = `<a class="shared-header-signin" data-account="https://account.barrels.gd" href="https://auth.barrels.gd/?returnTo=https://barrels.gd/">Sign in</a>`;
    run();
  }

  it("puts the initials and the menu in place of Sign in", async () => {
    open({ initials: "KB", name: "Keisha <b>", photoUrl: null });
    await vi.waitFor(() => expect(corner()).not.toBeNull());
    expect(readHeaderPerson).toHaveBeenCalledWith("https://auth.barrels.gd");
    expect(signIn()).toBeNull();
    const button = corner()?.querySelector("summary");
    expect(button?.textContent).toBe("KB");
    expect(button?.getAttribute("aria-label")).toBe(
      "Account menu for Keisha <b>"
    );
    // The name is text, never markup.
    expect(corner()?.querySelector("b")).toBeNull();
    const links = [...(corner()?.querySelectorAll("a") ?? [])];
    expect(links.map((link) => link.textContent)).toEqual([
      "Manage your Barrels account",
      "Sign out",
    ]);
    expect(links[1]?.href).toContain("https://auth.barrels.gd/sign-out?");
  });

  it("shows a plain icon for an account without a name", async () => {
    open({ initials: "", name: "Your account", photoUrl: null });
    await vi.waitFor(() => expect(corner()).not.toBeNull());
    const button = corner()?.querySelector("summary");
    expect(button?.textContent).toBe("");
    expect(button?.querySelector("svg")).not.toBeNull();
    expect(button?.getAttribute("aria-label")).toBe(
      "Account menu for Your account"
    );
  });

  it("shows the photo only once it has loaded", async () => {
    const photoUrl = "https://auth.barrels.gd/who/photo";
    open({ initials: "KB", name: "Keisha", photoUrl });
    await vi.waitFor(() => expect(corner()).not.toBeNull());
    expect(corner()?.querySelector("img")).toBeNull();
    expect(corner()?.textContent).toContain("KB");
  });

  it("keeps Sign in when nobody is there, and returns to this page", async () => {
    open(null);
    await vi.waitFor(() => expect(readHeaderPerson).toHaveBeenCalled());
    // Let the answer reach the page before looking.
    await new Promise((done) => setTimeout(done, 0));
    expect(corner()).toBeNull();
    const target = new URL(signIn()?.href ?? "").searchParams.get("returnTo");
    expect(target).toBe(window.location.origin + window.location.pathname);
  });
});
