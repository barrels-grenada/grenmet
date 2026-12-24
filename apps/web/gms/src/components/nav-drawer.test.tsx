import { readFileSync } from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NavDrawer } from "@/components/nav-drawer";
import {
  isComing,
  isUnfinishedPath,
  NAV_SECTIONS,
  PUBLIC_NAV_SECTIONS,
  sectionLinks,
} from "@/lib/nav-sections";

// The theme toggle needs the preferences provider; it has its own test.
vi.mock("@/components/theme-toggle", () => ({ ThemeToggle: () => null }));

const [FIRST_SECTION, SECOND_SECTION] = PUBLIC_NAV_SECTIONS;
if (!(FIRST_SECTION && SECOND_SECTION)) {
  throw new Error("PUBLIC_NAV_SECTIONS needs at least two sections");
}
const ALERTS_WITH_STATUS = /^Alerts\s*No active alerts/u;
const SIGN_IN = /^Sign in/u;

describe("NavDrawer", () => {
  it("renders nothing while closed", () => {
    const { container } = render(
      <NavDrawer onClose={() => undefined} open={false} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("has no account block and no sign-in button", () => {
    render(<NavDrawer onClose={() => undefined} open />);
    expect(screen.queryByText("Your account")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: SIGN_IN })).toBeNull();
  });

  it("lists every top-level section", () => {
    render(<NavDrawer onClose={() => undefined} open />);
    for (const section of PUBLIC_NAV_SECTIONS) {
      expect(screen.getByText(section.label)).toBeInTheDocument();
    }
  });

  it("has shortcuts to finished pages only, then the social accounts", () => {
    render(<NavDrawer onClose={() => undefined} open />);
    const hrefs = screen
      .getAllByRole("link")
      .map((link) => link.getAttribute("href") ?? "");
    expect(hrefs.filter(isUnfinishedPath)).toEqual([]);
    expect(screen.getByRole("link", { name: "Satellite" })).toHaveAttribute(
      "href",
      "/weather/satellite"
    );
    for (const name of ["Facebook", "Instagram", "WhatsApp"]) {
      expect(
        screen.getByRole("link", { name: `GMS on ${name}` })
      ).toBeInTheDocument();
    }
  });

  it("hides Coming and planned links from the menu", async () => {
    const user = userEvent.setup();
    render(<NavDrawer onClose={() => undefined} open />);
    const section = NAV_SECTIONS.find((candidate) =>
      sectionLinks(candidate).some(isComing)
    );
    const link = section ? sectionLinks(section).find(isComing) : undefined;
    if (!(section && link)) throw new Error("no Coming link in the data");

    const visible = PUBLIC_NAV_SECTIONS.find(
      (candidate) => candidate.label === section.label
    );
    if (visible) await user.click(screen.getByText(visible.label));

    expect(
      screen
        .queryAllByRole("link")
        .some((element) => element.getAttribute("href") === link.href)
    ).toBe(false);
  });

  it("lists a section's links under their group headings, without descriptions", async () => {
    const user = userEvent.setup();
    render(<NavDrawer onClose={() => undefined} open />);

    await user.click(screen.getByText(FIRST_SECTION.label));

    for (const group of FIRST_SECTION.groups) {
      expect(
        screen.getByText(group.heading, { selector: "p" })
      ).toBeInTheDocument();
      for (const link of group.links) {
        // A "Coming" label is part of the accessible name, so match the start.
        const hrefs = screen
          .getAllByRole("link", {
            name: new RegExp(
              `^${link.name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`,
              "u"
            ),
          })
          .map((element) => element.getAttribute("href"));
        expect(hrefs).toContain(link.href);
      }
    }
    expect(
      screen.queryByText(FIRST_SECTION.groups[0]?.links[0]?.description ?? "")
    ).toBeNull();
  });

  it("keeps one section open at a time", async () => {
    const user = userEvent.setup();
    render(<NavDrawer onClose={() => undefined} open />);
    const first = FIRST_SECTION;
    const second = SECOND_SECTION;
    await user.click(screen.getByRole("button", { name: first.label }));
    await user.click(screen.getByRole("button", { name: second.label }));
    expect(
      screen.getByRole("button", { name: first.label })
    ).not.toHaveAttribute("data-panel-open");
  });

  it("marks the expanded section so its trigger can be styled", async () => {
    const user = userEvent.setup();
    render(<NavDrawer onClose={() => undefined} open />);

    const trigger = screen.getByRole("button", { name: FIRST_SECTION.label });
    expect(trigger).not.toHaveAttribute("data-panel-open");

    await user.click(trigger);

    // Base UI emits data-panel-open, not data-open — the open-state styling
    // hangs off this attribute, so pin it here.
    expect(trigger).toHaveAttribute("data-panel-open");
  });

  it("closes when a link is followed", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<NavDrawer onClose={onClose} open />);

    await user.click(screen.getByText(FIRST_SECTION.label));
    const link = screen.getByRole("link", {
      name: new RegExp(`^${FIRST_SECTION.groups[0]?.links[0]?.name}`, "iu"),
    });
    expect(link).toHaveAttribute(
      "href",
      FIRST_SECTION.groups[0]?.links[0]?.href
    );
    // Verify the close callback without asking jsdom to navigate documents.
    link.addEventListener("click", (event) => event.preventDefault(), {
      once: true,
    });
    await user.click(link);

    expect(onClose).toHaveBeenCalled();
  });

  it("puts the warning status on the Alerts section", () => {
    render(
      <NavDrawer
        alerts={{ activeCount: 0, groups: [], status: "ok" }}
        green={{ status: "ok", count: 0, other: 0, complete: true }}
        onClose={() => undefined}
        open
      />
    );
    expect(
      screen.getByRole("button", { name: ALERTS_WITH_STATUS })
    ).toBeInTheDocument();
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<NavDrawer onClose={onClose} open />);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });

  it("omits the status tag when no alert result is supplied", () => {
    render(<NavDrawer onClose={() => undefined} open />);
    expect(screen.queryByText("No active alerts")).not.toBeInTheDocument();
  });
});

/** jsdom has no matchMedia; answer the reduced-motion question for a test. */
function setReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reduce && query === "(prefers-reduced-motion: reduce)",
      media: query,
    }))
  );
}

describe("NavDrawer fade", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function menu() {
    return screen.queryByRole("dialog", { name: "Site menu" });
  }

  it("marks the open menu for the fade-in", () => {
    setReducedMotion(false);
    render(<NavDrawer onClose={() => undefined} open />);
    expect(menu()).toHaveAttribute("data-state", "open");
    expect(menu()).toHaveClass("gm-menu-sheet");
    expect(menu()).not.toHaveAttribute("data-resumed");
  });

  it("keeps the closing menu for its fade and removes it when the fade ends", () => {
    setReducedMotion(false);
    const { container, rerender } = render(
      <NavDrawer onClose={() => undefined} open />
    );

    rerender(<NavDrawer onClose={() => undefined} open={false} />);
    const closing = menu();
    expect(closing).toHaveAttribute("data-state", "closed");
    // The page scrolls again as soon as the menu starts to close.
    expect(document.body.style.overflow).toBe("");

    // An animation inside the menu ending is not the menu's own fade.
    const inner = closing?.querySelector("nav");
    if (!(closing && inner)) throw new Error("the closing menu is missing");
    fireEvent.animationEnd(inner);
    expect(menu()).toBeInTheDocument();

    fireEvent.animationEnd(closing);
    expect(container).toBeEmptyDOMElement();
  });

  it("removes the closing menu after a limit if the fade never reports its end", () => {
    vi.useFakeTimers();
    setReducedMotion(false);
    const { container, rerender } = render(
      <NavDrawer onClose={() => undefined} open />
    );

    rerender(<NavDrawer onClose={() => undefined} open={false} />);
    expect(menu()).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(container).toBeEmptyDOMElement();
  });

  it("stays open when reopened during the fade-out", () => {
    vi.useFakeTimers();
    setReducedMotion(false);
    const { rerender } = render(<NavDrawer onClose={() => undefined} open />);

    rerender(<NavDrawer onClose={() => undefined} open={false} />);
    rerender(<NavDrawer onClose={() => undefined} open />);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(menu()).toHaveAttribute("data-state", "open");
    // Shown at once: fading in again from nothing would flash.
    expect(menu()).toHaveAttribute("data-resumed");
  });

  it("removes the menu at once for a visitor who asked for reduced motion", () => {
    setReducedMotion(true);
    const { container, rerender } = render(
      <NavDrawer onClose={() => undefined} open />
    );

    rerender(<NavDrawer onClose={() => undefined} open={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("locks page scrolling only while open", () => {
    setReducedMotion(false);
    const { rerender } = render(<NavDrawer onClose={() => undefined} open />);
    expect(document.body.style.overflow).toBe("hidden");
    rerender(<NavDrawer onClose={() => undefined} open={false} />);
    expect(document.body.style.overflow).toBe("");
  });

  it("stops listening for Escape once closed", async () => {
    setReducedMotion(false);
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = render(<NavDrawer onClose={onClose} open />);
    rerender(<NavDrawer onClose={onClose} open={false} />);
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("only animates when the visitor has not asked for reduced motion", () => {
    const css = readFileSync(
      path.resolve(import.meta.dirname, "../app/globals.css"),
      "utf8"
    );
    const guarded = css.slice(
      css.indexOf("@media (prefers-reduced-motion: no-preference)")
    );
    expect(guarded).toContain("animation: gm-menu-in 280ms cubic-bezier");
    expect(guarded).toContain(
      '.gm-menu-sheet[data-state="open"]:not([data-resumed])'
    );
    expect(guarded).toContain("animation: gm-menu-out 200ms cubic-bezier");
    // Nothing outside that block animates the sheet.
    const before = css.slice(0, css.length - guarded.length);
    expect(before).not.toContain(".gm-menu-sheet");
  });
});

describe("the animation library", () => {
  it("is not imported by the menu or the root layout", () => {
    for (const file of ["nav-drawer.tsx", "../app/layout.tsx"]) {
      const source = readFileSync(
        path.resolve(import.meta.dirname, file),
        "utf8"
      );
      expect(source).not.toContain("motion/react");
    }
  });
});
