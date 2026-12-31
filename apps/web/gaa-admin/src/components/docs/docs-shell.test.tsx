// @vitest-environment jsdom

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { docsCollections } from "@/lib/docs/chapters";
import { docsPages } from "@/lib/docs/pages";
import { docsSearchIndex } from "@/lib/docs/search-index";
import { DocsMdxContent } from "./docs-mdx-content";
import { DocsShell } from "./docs-shell";

const CLIENT_DATA_IMPORT =
  /^import (?!type ).*(?:docs\/pages|docs\/search-index|docs\/chapters|content-collections)/mu;
const PLAN_PAGE = /^\/docs\/hurricane-plan/u;
const PLAN_OPTION = /Tropical Cyclone Emergency Plan/u;

const push = vi.hoisted(() => vi.fn());
const shown = vi.hoisted(() => ({ path: "" }));
// next/image needs the size of a static import, which the test build lacks.
// The guide reads the desk address, a server setting that jsdom may not read.
vi.mock("@/lib/env", () => ({ getCapDeskUrl: () => undefined }));
vi.mock("@barrelsgd/gms/components/logo", () => ({ Logo: () => null }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  usePathname: () => shown.path,
  useRouter: () => ({ push }),
}));

const frame = () => (
  <DocsShell collections={docsCollections()} searchIndex={docsSearchIndex()}>
    <p>
      page text <a href="/docs/objectives">Read the objectives</a>
    </p>
  </DocsShell>
);

beforeEach(() => {
  push.mockClear();
  shown.path = "/docs/pre-season/security";
  // jsdom has no layout; the result list scrolls the chosen row into view.
  Element.prototype.scrollIntoView = vi.fn();
});

describe("documentation frame", () => {
  it("has its own top bar, menu and way back to the portal", () => {
    render(frame());
    expect(
      screen.getByRole("link", { name: "Back to the portal" })
    ).toHaveAttribute("href", "/");
    const menu = screen.getByRole("navigation", {
      name: "Resource centre pages",
    });
    expect(within(menu).getByRole("link", { current: "page" })).toHaveAttribute(
      "href",
      "/docs/pre-season/security"
    );
    expect(screen.getByRole("main")).toHaveTextContent("page text");
  });

  it("moves focus to the page when another page is shown", () => {
    const { rerender } = render(frame());
    expect(screen.getByRole("main")).not.toHaveFocus();
    shown.path = "/docs/objectives";
    rerender(frame());
    expect(screen.getByRole("main")).toHaveFocus();
  });

  it("opens the phone menu, and closes it with focus back on its button", async () => {
    const user = userEvent.setup();
    render(frame());
    const button = screen.getByRole("button", { name: "Menu" });
    await user.click(button);
    const dialog = await screen.findByRole("dialog", {
      name: "Met Office Resource Centre",
    });
    expect(
      within(dialog).getByRole("link", { name: "Objectives" })
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(button).toHaveFocus();
    });
  });

  it("moves focus to the page, not to a link in it, after a menu choice", async () => {
    const user = userEvent.setup();
    render(frame());
    await user.click(screen.getByRole("button", { name: "Menu" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("link", { name: "Objectives" }));
    await vi.waitFor(() => {
      expect(screen.getByRole("main")).toHaveFocus();
    });
  });

  it("searches the text of the pages and opens a result by keyboard", async () => {
    const user = userEvent.setup();
    render(frame());
    await user.keyboard("{Control>}k{/Control}");
    const box = await screen.findByRole("combobox");
    await user.type(box, "Lauriston gateway");
    expect(
      screen.getByRole("option", { name: PLAN_OPTION })
    ).toBeInTheDocument();
    await user.keyboard("{Enter}");
    expect(push).toHaveBeenCalledWith(expect.stringMatching(PLAN_PAGE));
  });

  it("says when only the first pages are listed", async () => {
    const user = userEvent.setup();
    render(frame());
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox"), "the");
    expect(screen.getAllByRole("option")).toHaveLength(12);
    expect(screen.getByRole("status")).toHaveTextContent("Showing 12 of");
  });

  it("starts clean when the keyboard opens it again", async () => {
    const user = userEvent.setup();
    render(frame());
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox"), "radar");
    await user.keyboard("{Control>}k{/Control}");
    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    await user.keyboard("{Control>}k{/Control}");
    expect(await screen.findByRole("combobox")).toHaveValue("");
  });

  it("says when nothing matches", async () => {
    const user = userEvent.setup();
    render(frame());
    await user.click(
      screen.getByRole("button", { name: "Search documentation" })
    );
    await user.type(await screen.findByRole("combobox"), "qqqqzz");
    expect(screen.getByRole("status")).toHaveTextContent("No pages match");
  });
});

describe("documentation data", () => {
  it("puts every page in exactly one chapter of one collection", () => {
    const inMenu = docsCollections().flatMap((collection) =>
      collection.chapters.flatMap((chapter) =>
        chapter.items.map((item) => item.href)
      )
    );
    const all = docsPages
      .filter((page) => page.path !== "index")
      .map((page) => `/docs/${page.path}`);
    expect([...inMenu].sort()).toEqual(all.sort());
  });

  it("indexes each h2 under the id the page gives it", () => {
    for (const page of docsSearchIndex()) {
      const docsPath =
        page.href === "/docs" ? "index" : page.href.slice("/docs/".length);
      const { container, unmount } = render(<DocsMdxContent path={docsPath} />);
      for (const section of page.sections) {
        if (section.id) {
          expect(
            container.querySelector(`h2[id="${section.id}"]`),
            `${docsPath}#${section.id}`
          ).not.toBeNull();
        }
      }
      unmount();
    }
  });

  it("keeps the page list and text out of browser scripts", () => {
    // A client component that imports them would ship staff documents in a
    // script that needs no sign-in.
    const dir = import.meta.dirname;
    const clients = readdirSync(dir)
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => readFileSync(path.join(dir, file), "utf8"))
      .filter((source) => source.startsWith('"use client"'));
    expect(clients.length).toBeGreaterThan(0);
    for (const source of clients) {
      expect(source).not.toMatch(CLIENT_DATA_IMPORT);
    }
  });
});
