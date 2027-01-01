import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

const loadLogEntry = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({ accessToken: "tok", userId: "user-a" }),
}));
vi.mock("@/lib/menu", () => ({
  menuFor: () => Promise.resolve({ requests: false, safety: false }),
}));
vi.mock("@/lib/actions", () => ({ loadLogEntry }));
vi.mock("@/lib/handover", () => ({ HANDOVER_CONFLICTS: { followUp: "No." } }));

import { followUpFormSchema } from "@/lib/inputs";
import LogEntryPage from "./page";

it("closes the open item in the version that was read", async () => {
  const version = "2026-12-23T10:00:00.123456Z";
  loadLogEntry.mockResolvedValue({
    kind: "ok",
    organisationName: "Example Airport",
    entry: {
      comments: [],
      follow_up_at: version,
      occurred_at: version,
      text: "Renew the lamp",
      updated_at: version,
    },
  });
  const params = Promise.resolve({ id: "ole_1", org: "gaa" });
  render(await LogEntryPage({ params }));
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    "Ops log entry"
  );
  const button = screen.getByRole<HTMLButtonElement>("button", {
    name: "Close open item",
  });
  const sent = Object.fromEntries(new FormData(button.form ?? undefined));
  expect(followUpFormSchema.parse(sent)).toEqual({ change: "close", version });
  expect(followUpFormSchema.safeParse({ change: "close" }).success).toBe(false);
  const forms = [...document.querySelectorAll('form[method="post"]')];
  expect(forms).toHaveLength(2);
  for (const form of forms) {
    expect(form.querySelector('[name="writer"]')).toHaveValue("user-a");
  }
});

it("heads the page when the entry cannot be read", async () => {
  loadLogEntry.mockResolvedValue({ kind: "error" });
  const params = Promise.resolve({ id: "ole_1", org: "gaa" });
  render(await LogEntryPage({ params }));
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
    "Ops log entry"
  );
});
