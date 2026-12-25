import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const flash = vi.hoisted(() => ({ value: "" }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "ops_flash" ? { value: flash.value } : undefined,
    }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/session", () => ({
  requireSession: () => Promise.resolve({ accessToken: "tok" }),
}));
const failed = vi.hoisted(() => () => Promise.resolve({ kind: "failed" }));
vi.mock("@/lib/actions", () => ({
  loadFormChoices: vi.fn(),
  loadIncident: failed,
  loadLogEntry: failed,
}));
vi.mock("@/lib/handover", () => ({
  HANDOVER_CONFLICTS: {},
  loadHandover: failed,
}));
vi.mock("@/lib/load-picture", () => ({ loadPicture: failed }));

import IncidentPage from "./[org]/incidents/[id]/page";
import LogEntryPage from "./[org]/log/entries/[id]/page";
import HandoverPage from "./[org]/log/handovers/[id]/page";
import NowPage from "./[org]/page";

const params = Promise.resolve({ org: "gaa", id: "x_1" });
const pages = [
  ["incident", () => IncidentPage({ params })],
  ["log entry", () => LogEntryPage({ params })],
  ["handover", () => HandoverPage({ params })],
  ["Now", () => NowPage({ params, searchParams: Promise.resolve({}) })],
] as const;
const BELOW = /below/u;

afterEach(cleanup);

describe.each(pages)("the %s page when its read fails", (_name, page) => {
  it("still says that the post was lost", async () => {
    flash.value = "signed-out.post";
    render(await page());
    expect(
      screen.getByText(
        "Your session ended. This was not saved. Please enter it again."
      )
    ).toBeVisible();
    expect(screen.getAllByRole("alert")).toHaveLength(2);
  });
});

describe("an unconfirmed post when the incident cannot be read", () => {
  it.each(["action", "check", "note", "reopen"])(
    "does not point at a list that is not there (%s)",
    async (form) => {
      flash.value = `failed.${form}`;
      render(await IncidentPage({ params }));
      const [notice] = screen.getAllByRole("alert");
      expect(notice).toHaveTextContent("We could not confirm");
      expect(notice).not.toHaveTextContent(BELOW);
    }
  );
});
