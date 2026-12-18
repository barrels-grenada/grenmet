import type { StaffShellFrame as StaffShellFrameType } from "@barrelsgd/gms/components/staff-shell-frame";
import { render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { staffGate } from "@/test/desk-gate.fixture";

const gate = vi.hoisted(() => ({ getDeskGate: vi.fn() }));
vi.mock("@/lib/desk/gate", () => gate);
vi.mock("@/components/desk/api-client", () => ({ DeskApiClient: () => null }));
vi.mock("next/navigation", () => ({ usePathname: () => "/desk/new" }));
// The async shell reads a cookie; render its synchronous frame instead.
vi.mock("@barrelsgd/gms/components/staff-shell", async () => {
  const { StaffShellFrame: Frame } = await import(
    "@barrelsgd/gms/components/staff-shell-frame"
  );
  return {
    StaffShell: (props: ComponentProps<typeof StaffShellFrameType>) => (
      <Frame {...props} defaultOpen />
    ),
  };
});

import DeskLayout from "./layout";

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    addEventListener: () => undefined,
    addListener: () => undefined,
    dispatchEvent: () => false,
    matches: false,
    media: query,
    onchange: null,
    removeEventListener: () => undefined,
    removeListener: () => undefined,
  })) as typeof window.matchMedia;
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("desk shell", () => {
  it("renders the desk menu in the shared staff sidebar, marking the current page", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    render(await DeskLayout({ children: <p>Page body</p> }));
    const nav = screen.getByRole("navigation", { name: "Desk" });
    expect(nav.querySelectorAll("a").length).toBeGreaterThanOrEqual(4);
    expect(screen.getByRole("link", { name: "Board" })).toHaveAttribute(
      "href",
      "/desk"
    );
    expect(screen.getByRole("link", { current: "page" })).toHaveTextContent(
      "New warning"
    );
    expect(screen.getByText("Page body")).toBeInTheDocument();
  });

  it("keeps the main landmark target for the skip link", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    render(await DeskLayout({ children: null }));
    expect(screen.getAllByRole("main")).toHaveLength(1);
    const target = document.getElementById("main-content");
    expect(target).not.toBeNull();
    expect(target?.getAttribute("tabindex")).toBe("-1");
    expect(target?.closest("main")).toBe(screen.getByRole("main"));
  });

  it("gives the Sign out button a 44px target", async () => {
    gate.getDeskGate.mockResolvedValue(staffGate());
    render(await DeskLayout({ children: null }));
    const logout = screen.getByRole("button", { name: "Sign out" });
    expect(logout.classList.contains("min-h-11")).toBe(true);
  });

  it("shows no menu when the account is signed in but not staff", async () => {
    gate.getDeskGate.mockResolvedValue({
      email: "a@example.test",
      status: "refused",
    });
    render(await DeskLayout({ children: null }));
    expect(screen.queryByRole("link", { name: "Board" })).toBeNull();
    expect(screen.getByText("a@example.test")).toBeInTheDocument();
  });

  it("renders a bare frame, no menu or sign-out, when signed out", async () => {
    gate.getDeskGate.mockResolvedValue({ status: "signed-out" });
    render(await DeskLayout({ children: <p>Sign in</p> }));
    expect(screen.queryByRole("navigation", { name: "Desk" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
    expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
  });
});
