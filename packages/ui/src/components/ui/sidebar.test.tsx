// @vitest-environment jsdom
import * as React from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Sidebar,
  SidebarMenuButton,
  SidebarProvider,
  SidebarTrigger,
} from "./sidebar";

const LINK = 'a[href="/agenda"]';
const TOOLTIP = '[data-slot="tooltip-content"]';

function Menu({
  onClick,
  open,
  tooltip = "Open agenda",
}: {
  readonly onClick?: React.MouseEventHandler<HTMLButtonElement>;
  readonly open: boolean;
  readonly tooltip?: React.ComponentProps<typeof SidebarMenuButton>["tooltip"];
}) {
  return (
    <SidebarProvider open={open}>
      <SidebarTrigger />
      <Sidebar collapsible="icon">
        <SidebarMenuButton
          onClick={onClick}
          render={<a href="/agenda" />}
          tooltip={tooltip}
        >
          Agenda
        </SidebarMenuButton>
      </Sidebar>
    </SidebarProvider>
  );
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("innerWidth", 1024);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  React.act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("SidebarMenuButton tooltip", () => {
  it("closes the phone sheet with one Escape while the link has focus", async () => {
    vi.stubGlobal("innerWidth", 390);
    await React.act(() => root.render(<Menu open={false} />));
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-slot="sidebar-trigger"]'
    );
    await React.act(() => trigger?.click());

    const sheet = document.querySelector('[role="dialog"]');
    expect(sheet?.hasAttribute("data-open")).toBe(true);
    const link = sheet?.querySelector<HTMLAnchorElement>(LINK);
    await React.act(() => link?.focus());
    expect(document.activeElement).toBe(link);

    await React.act(() => {
      link?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })
      );
    });
    expect(sheet?.hasAttribute("data-open")).toBe(false);
    expect(document.querySelector(TOOLTIP)).toBeNull();
  });

  it("shows the tooltip on focus when the desktop sidebar is collapsed", async () => {
    const tooltip = { children: "Open agenda", className: "agenda-tooltip" };
    await React.act(() => root.render(<Menu open={false} tooltip={tooltip} />));
    const link = container.querySelector<HTMLAnchorElement>(LINK);
    await React.act(() => link?.focus());
    expect(document.activeElement).toBe(link);

    const popup = document.querySelector(TOOLTIP);
    expect(popup?.textContent).toBe("Open agenda");
    expect(popup?.hasAttribute("data-open")).toBe(true);
    expect(popup?.classList.contains("agenda-tooltip")).toBe(true);
    expect(popup?.hasAttribute("hidden")).toBe(false);
  });

  it("does not open a tooltip on focus when the desktop sidebar is open", async () => {
    await React.act(() => root.render(<Menu open />));
    const link = container.querySelector<HTMLAnchorElement>(LINK);
    await React.act(() => link?.focus());

    expect(document.activeElement).toBe(link);
    expect(document.querySelector(TOOLTIP)).toBeNull();
  });

  it("keeps the same focused link when the desktop sidebar collapses and opens", async () => {
    const onClick = vi.fn((event: React.MouseEvent) => event.preventDefault());
    await React.act(() => root.render(<Menu onClick={onClick} open />));
    const link = container.querySelector<HTMLAnchorElement>(LINK);
    await React.act(() => link?.focus());
    expect(document.activeElement).toBe(link);

    await React.act(() => root.render(<Menu onClick={onClick} open={false} />));
    expect(container.querySelector(LINK)).toBe(link);
    expect(document.activeElement).toBe(link);
    await React.act(() => link?.click());
    expect(onClick).toHaveBeenCalledTimes(1);

    await React.act(() => root.render(<Menu onClick={onClick} open />));
    expect(container.querySelector(LINK)).toBe(link);
    expect(document.activeElement).toBe(link);
    await React.act(() => link?.click());
    expect(onClick).toHaveBeenCalledTimes(2);
  });
});
