import { expect, it, vi } from "vitest";

vi.mock("@/lib/session", () => ({
  getSession: () => Promise.resolve({ accessToken: "tok", userId: "u-me" }),
}));
vi.mock("@/lib/work/data", () => ({
  WORK_CHANGES: {
    note: () => () =>
      Promise.resolve({ kind: "conflict", message: "The order is closed." }),
  },
}));

import { POST } from "./[id]/[step]/route";

it("keeps a plain note when the order has closed", async () => {
  const text = "The new lamp is in the store.";
  const response = await POST(
    new Request("https://ops.test/api/org/gaa/work/wor_1/note", {
      body: new URLSearchParams({
        request: "00000000-0000-4000-8000-0000000000aa",
        text,
        writer: "u-me",
      }),
      headers: {
        host: "ops.test",
        origin: "https://ops.test",
        "x-forwarded-proto": "https",
      },
      method: "POST",
    }),
    { params: Promise.resolve({ id: "wor_1", org: "gaa", step: "note" }) }
  );
  expect(response.status).toBe(409);
  expect(await response.text()).toContain(text);
});
