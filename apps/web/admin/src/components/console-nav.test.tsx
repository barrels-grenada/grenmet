import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { adminShellMock, preferencesMock } from "@/test/admin-shell";
import { CONSOLE_NAV, visibleNav } from "./console-nav";
import { ConsoleShell } from "./console-shell";

const pathname = vi.hoisted(() => ({ current: "/" }));
vi.mock("next/navigation", () => ({
  usePathname: () => pathname.current,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@barrelsgd/admin-kit/components/admin-shell", () => adminShellMock());
vi.mock("@barrelsgd/theme/components/preferences-provider", () =>
  preferencesMock()
);

const urlsOf = (holder: { isSuperuser: boolean; keys: string[] }) =>
  visibleNav(holder).flatMap((group) => group.items.map((i) => i.url));
const allUrls = CONSOLE_NAV.flatMap((group) => group.items.map((i) => i.url));

const RE_1 = /theme/iu;

describe("key-aware navigation", () => {
  it("shows a superuser every section", () => {
    expect(urlsOf({ isSuperuser: true, keys: [] })).toEqual(allUrls);
  });

  it("shows a holder only the sections whose key they hold", () => {
    expect(
      urlsOf({
        isSuperuser: false,
        keys: [
          "app.barrels-admin.access",
          "billing.manage",
          "moderation.organisers.read",
        ],
      })
    ).toEqual(["/", "/invoices", "/receivables", "/customers"]);
  });

  it("never shows superuser-only sections to a holder", () => {
    const urls = urlsOf({
      isSuperuser: false,
      keys: ["app.barrels-admin.access", "user.read.all"],
    });
    expect(urls).toContain("/people");
    expect(urls).not.toContain("/roles");
    expect(urls).not.toContain("/superusers");
  });

  it("drops groups left empty", () => {
    const groups = visibleNav({
      isSuperuser: false,
      keys: ["app.barrels-admin.access", "feature_flags.manage"],
    });
    expect(groups.map((group) => group.id)).toEqual(["platform", "settings"]);
    expect(groups.flatMap((g) => g.items.map((i) => i.url))).toEqual([
      "/",
      "/flags",
    ]);
  });
});

describe("ConsoleShell", () => {
  function renderShell(path: string, isSuperuser = true) {
    pathname.current = path;
    return render(
      <ConsoleShell
        account="a1"
        email="staff@barrels.gd"
        holder={{
          isSuperuser,
          keys: isSuperuser ? [] : ["app.barrels-admin.access"],
        }}
        name="Staff Person"
      >
        <p>Page body</p>
      </ConsoleShell>
    );
  }

  it("draws the page in one main landmark, with the person and Sign out", () => {
    renderShell("/");
    expect(
      within(screen.getByRole("main")).getByText("Page body")
    ).toBeInTheDocument();
    expect(screen.getAllByText("staff@barrels.gd").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Staff Person").length).toBeGreaterThan(0);
  });

  it("marks the current section, including on a sub-page", () => {
    renderShell("/organisations/abc");
    const current = screen
      .getAllByRole("link", { current: "page" })
      .map((link) => link.getAttribute("href"));
    expect(current).toContain("/organisations");
    expect(current).not.toContain("/");
  });

  it("offers a holder only the links they may open", () => {
    renderShell("/", false);
    expect(
      screen.queryByRole("link", { name: "Superusers" })
    ).not.toBeInTheDocument();
  });

  it("has no theme switcher: the console is light only", () => {
    renderShell("/");
    expect(screen.queryByRole("button", { name: RE_1 })).toBeNull();
  });
});
