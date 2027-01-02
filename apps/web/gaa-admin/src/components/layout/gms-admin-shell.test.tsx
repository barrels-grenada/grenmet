// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { NO_MENU_RIGHTS } from "@/navigation/sidebar-items";
import { GmsAdminShell } from "./gms-admin-shell";

const captured = vi.hoisted(() => ({
  props: undefined as Record<string, unknown> | undefined,
}));

vi.mock("@barrelsgd/admin-kit/components/admin-shell", () => ({
  AdminShell: (props: Record<string, unknown> & { children: ReactNode }) => {
    captured.props = props;
    return <div data-testid="kit-shell">{props.children}</div>;
  },
}));
vi.mock("@barrelsgd/gms/components/logo", () => ({ Logo: () => null }));
vi.mock("@/components/notifications/notification-bell", () => ({
  NotificationBell: () => <span>bell</span>,
}));
vi.mock("@/lib/fonts/registry", () => ({
  fontOptions: [{ key: "inter", label: "Inter" }],
}));
vi.mock("@/lib/env", () => ({ getCapDeskUrl: () => "https://cap.test/desk" }));

describe("GmsAdminShell", () => {
  it("shows Janitor to a person with the janitor rights", () => {
    render(
      <GmsAdminShell
        menuRights={{ ...NO_MENU_RIGHTS, janitor: true, janitorProblems: true }}
        switchedOn={new Set()}
        user={{ email: "staff@example.com", id: "ann", name: "Staff" }}
      >
        <p>x</p>
      </GmsAdminShell>
    );
    const groups = captured.props?.navigation as {
      items: { id: string }[];
    }[];
    expect(
      groups.flatMap((group) => group.items.map((item) => item.id))
    ).toContain("janitor");
  });

  it("renders the page inside the shared admin shell with the GMS brand", () => {
    render(
      <GmsAdminShell
        menuRights={NO_MENU_RIGHTS}
        switchedOn={new Set()}
        user={{ email: "staff@example.com", id: "ann", name: "Staff" }}
      >
        <p>page body</p>
      </GmsAdminShell>
    );
    expect(screen.getByTestId("kit-shell")).toHaveTextContent("page body");
    expect(captured.props?.brand).toMatchObject({
      href: "/",
      name: "GMS Admin",
    });
  });

  it("keeps the bell, both sign-out choices and the profile link", () => {
    render(
      <GmsAdminShell
        menuRights={NO_MENU_RIGHTS}
        switchedOn={new Set()}
        user={{ email: "staff@example.com", id: "ann", name: "Staff" }}
      >
        <p>x</p>
      </GmsAdminShell>
    );
    const user = captured.props?.user as {
      links: { href: string }[];
      signOut: { action: string; fields?: Record<string, string> }[];
    };
    expect(user.links.map((link) => link.href)).toEqual(["/profile"]);
    expect(user.signOut.map((entry) => entry.action)).toEqual([
      "/auth/logout",
      "/auth/logout-all",
    ]);
    // Both are for the person this page was drawn for.
    expect(user.signOut.map((entry) => entry.fields)).toEqual([
      { account: "ann" },
      { account: "ann" },
    ]);
    expect(captured.props?.notifications).toBeTruthy();
    expect(captured.props?.layoutControls).toEqual({
      fontOptions: [{ key: "inter", label: "Inter" }],
    });
  });

  it("passes the filtered navigation and keeps the off-nav pages searchable", () => {
    render(
      <GmsAdminShell
        menuRights={NO_MENU_RIGHTS}
        switchedOn={new Set()}
        user={{ email: "staff@example.com", id: "ann", name: "Staff" }}
      >
        <p>x</p>
      </GmsAdminShell>
    );
    const groups = captured.props?.navigation as {
      items: { id: string }[];
    }[];
    const ids = groups.flatMap((group) => group.items.map((item) => item.id));
    expect(ids).toContain("wxwatch");
    expect(ids).not.toContain("hr");
    const search = captured.props?.search as {
      extraEntries: { id: string }[];
    };
    expect(search.extraEntries.map((entry) => entry.id)).toEqual([
      "organisation-settings",
      "staff",
      "climate-bulletin",
      "taf-metar",
      "hr-setup",
      "hr-reports",
    ]);
  });
});
