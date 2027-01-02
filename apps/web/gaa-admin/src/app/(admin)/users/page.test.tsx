import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useSignalCms } from "@/components/users/signal-cms";

const switchedOn = vi.hoisted(() => vi.fn());
vi.mock("@/components/hr/setup/job-roles-switch", () => ({
  JobRolesSwitch: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/lib/switched-on", () => ({ switchedOn }));
vi.mock("@/lib/auth-config", () => ({
  getAuthAppUrl: () => "https://auth.test",
}));
vi.mock("@/components/users/users-manager", () => ({
  UsersManager: () => (
    <p>{useSignalCms() ? "with Signal" : "without Signal"}</p>
  ),
}));

import UsersPage from "./page";

it.each([
  ["with Signal", ["cms-signal"]],
  ["without Signal", []],
])(
  "tells the staff list whether the Signal access is open: %s",
  async (shown, on) => {
    switchedOn.mockResolvedValue(new Set(on));
    render(await UsersPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText(shown)).toBeInTheDocument();
    expect(switchedOn).toHaveBeenCalledWith(["job-roles", "cms-signal"]);
  }
);
