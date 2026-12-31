import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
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
vi.mock("@/lib/menu", () => ({
  menuFor: () => Promise.resolve({ requests: false, safety: false }),
}));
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

const WHO_CAN = /A log supervisor or an administrator can/u;
const FOR_NIGHT_DESK = /^Save\s?for Night desk$/u;

async function show(result: unknown) {
  loadLogAirports.mockResolvedValue(result);
  const element = await LogAirportsPage({
    params: Promise.resolve({ org: "gaa" }),
  });
  render(await ReportFrame(element.props as Parameters<typeof ReportFrame>[0]));
}

const ok = (logs: unknown[], mayChange = true) => ({
  kind: "ok",
  organisationName: "Example Airport",
  data: { logs, mayChange },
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
      "Herbert A. Blaize (TGPZ)",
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
      screen.getByText(
        "There is no ops log yet. Contact Barrels support to start one."
      )
    ).toBeTruthy();
    cleanup();
    await show({ kind: "no-access" });
    expect(screen.getByRole("alert").textContent).toContain(
      "Your role does not include the logs"
    );
  });

  it("asks for a new tick when another airport is chosen", async () => {
    await show(ok([{ id: "olg_1", name: "Operations", airport: null }]));
    const box = screen.getByRole<HTMLInputElement>("checkbox");
    const list = screen.getByRole<HTMLSelectElement>("combobox");
    fireEvent.change(list, { target: { value: "TGPY" } });
    fireEvent.click(box);
    expect(box.checked).toBe(true);
    fireEvent.change(list, { target: { value: "TGPZ" } });
    expect(box.checked).toBe(false);
    expect(list.value).toBe("TGPZ");
  });

  it("only shows the airports to somebody who may not change them", async () => {
    await show(
      ok([{ id: "olg_1", name: "Operations", airport: "TGPY" }], false)
    );
    expect(
      screen.getByText("Maurice Bishop International (TGPY)")
    ).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(WHO_CAN)).toBeTruthy();
  });

  it("explains a refusal without scripts", async () => {
    flash.value = "conflict.log-airport";
    await show(ok([{ id: "olg_1", name: "Operations", airport: "TGPY" }]));
    expect(screen.getByRole("alert").textContent).toContain(
      "a daily report of the log's airport was already sent"
    );
  });
});
