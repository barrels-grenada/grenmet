import { render, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { STAFF_ID } from "@/test/desk-gate.fixture";

const mocks = vi.hoisted(() => ({ path: "/desk", refresh: vi.fn() }));
const router = { refresh: mocks.refresh };
vi.mock("next/navigation", () => ({
  usePathname: () => mocks.path,
  useRouter: () => router,
}));

beforeEach(() => {
  mocks.path = "/desk";
  mocks.refresh.mockClear();
  vi.resetModules();
});

async function followLink(answer: Response) {
  const ask = vi.fn(async () => answer);
  vi.stubGlobal("fetch", ask);
  const { PerDesk } = await import("./per-desk");
  const page = () => (
    <PerDesk account={{ id: STAFF_ID, name: "Ana" }} notYou="">
      Desk
    </PerDesk>
  );
  const { rerender } = render(page());
  mocks.path = "/desk/new";
  rerender(page());
  await waitFor(() => expect(ask).toHaveBeenCalledOnce());
}

it.each(["somebody-else", null])(
  "has the desk read again after a link when %j is signed in",
  async (id) => {
    await followLink(Response.json({ id }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  }
);

it.each([
  ["the same person", Response.json({ id: STAFF_ID })],
  ["no answer", new Response("", { status: 503 })],
])("leaves the desk alone for %s", async (_name, answer) => {
  await followLink(answer);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(mocks.refresh).not.toHaveBeenCalled();
});
