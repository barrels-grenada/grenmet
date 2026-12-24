import { afterEach, expect, it, vi } from "vitest";
import { listMyOrganisations } from "@/lib/api";

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(path);
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

it("returns to sign-in if the session ends during the membership check", async () => {
  const read = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", read);
  await expect(listMyOrganisations("token")).rejects.toThrow(
    "/signin?sign_in=expired"
  );
  expect(read).toHaveBeenCalledOnce();
});
