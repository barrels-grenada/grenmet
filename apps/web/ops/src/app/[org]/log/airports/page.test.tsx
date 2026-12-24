import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const loadLogAirports = vi.hoisted(() => vi.fn());
const flash = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "ops_flash" && flash.value
          ? { value: flash.value }
          : undefined,
    }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/safety/load", () => ({ hasSafety: () => false }));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({ accessToken: "tok", email: "a@example.com" }),
}));
vi.mock("@/lib/log-airports", async (load) => ({
  ...(await load<typeof import("@/lib/log-airports")>()),
  loadLogAirports,
}));

import { ReportFrame } from "@/components/report-frame";
import LogAirportsPage from "./page";

const FOR_NIGHT_DESK = /^Save\s?for Night desk$/u;

async function show(result: unknown) {
  loadLogAirports.mockResolvedValue(result);
  const element = await LogAirportsPage({
    params: Promise.resolve({ org: "gaa" }),
  });
  render(await ReportFrame(element.props as Parameters<typeof ReportFrame>[0]));
}

const ok = (data: unknown) => ({
  kind: "ok",
  organisationName: "Example Airport",
  data,
});

afterEach(() => {
  cleanup();
  flash.value = undefined;
});

describe("the airports of the logs", () => {
  it("shows each log with its airport and a form of its own", async () => {
    await show(
      ok([
        { id: "olg_1", name: "Operations", airport: "TGPY" },
        { id: "olg_2", name: "Night desk", airport: null },
      ])
    );
    const first = screen.getByLabelText<HTMLSelectElement>(
      "Airport of Operations"
    );
    expect(first.value).toBe("TGPY");
    expect(
      within(first)
        .getAllByRole("option")
        .map((option) => option.textContent)
    ).toEqual([
      "Airport not named",
      "Maurice Bishop International (TGPY)",
      "Lauriston (TGPZ)",
    ]);
    const second = screen.getByLabelText<HTMLSelectElement>(
      "Airport of Night desk"
    );
    expect(second.value).toBe("");
    expect(second.form?.getAttribute("action")).toBe(
      "/api/org/gaa/log/olg_2/airport"
    );
    expect(new FormData(first.form ?? undefined).get("seen")).toBe("TGPY");
    const confirm = within(first.form ?? document.body).getByRole("checkbox");
    expect(confirm).toHaveProperty("required", true);
    expect(confirm).toHaveProperty("checked", false);
    expect(screen.getByRole("button", { name: FOR_NIGHT_DESK })).toBeTruthy();
  });

  it("says when there is no log, and when the role has no access", async () => {
    await show(ok([]));
    expect(
      screen.getByText("There is no ops log yet. Ask an administrator.")
    ).toBeTruthy();
    cleanup();
    await show({ kind: "no-access" });
    expect(screen.getByRole("alert").textContent).toContain(
      "The logs are not part of your role"
    );
  });

  it("explains a refusal without scripts", async () => {
    flash.value = "conflict.log-airport";
    await show(ok([{ id: "olg_1", name: "Operations", airport: "TGPY" }]));
    expect(screen.getByRole("alert").textContent).toContain(
      "a daily report of the log's airport was already sent"
    );
  });
});
