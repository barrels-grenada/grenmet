// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

const SCRIPT = readFileSync(
  resolve(process.cwd(), "../barrels/shared-header.mjs"),
  "utf8"
);

function mount() {
  document.body.innerHTML = `<a id="outside" href="/x">x</a>
    <details class="shared-header-grid"><summary>Apps</summary><a id="inside" href="/y">y</a></details>`;
  const script = document.createElement("script");
  script.textContent = SCRIPT;
  document.body.append(script);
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
