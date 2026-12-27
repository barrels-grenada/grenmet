import { afterEach, expect, it, vi } from "vitest";
import { getCatalogue, listMyOrganisations, requestAccess } from "@/lib/api";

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

const FIXTURE_ACCESS = "test-app-access";
const FIXTURE_ORG = "fixture-organisation";
const API_BASE = "http://localhost:8000/api/v1";

it.each([
  {
    method: "GET",
    path: "/models/catalogue",
    send: () => getCatalogue(FIXTURE_ACCESS, FIXTURE_ORG),
  },
  {
    method: "POST",
    path: "/models/access-requests",
    send: () => requestAccess(FIXTURE_ACCESS, FIXTURE_ORG, "A test request"),
  },
])(
  "refuses a $method redirect without reading its body",
  async ({ method, path, send }) => {
    const response = Response.json(
      { detail: "Fixture response" },
      { status: 307 }
    );
    const json = vi.spyOn(response, "json");
    const read = vi.fn<typeof fetch>().mockResolvedValue(response);
    vi.stubGlobal("fetch", read);

    await expect(send()).rejects.toMatchObject({
      status: 307,
      message: "Request failed (307)",
    });

    expect(read).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith(
      `${API_BASE}${path}`,
      expect.objectContaining({
        cache: "no-store",
        method,
        redirect: "manual",
        signal: expect.any(AbortSignal),
      })
    );
    const headers = new Headers(read.mock.calls[0]?.[1]?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${FIXTURE_ACCESS}`);
    expect(headers.get("x-barrels-organisation")).toBe(FIXTURE_ORG);
    expect(json).not.toHaveBeenCalled();
  }
);

it.each([403, 409])("retains the API's message for HTTP %s", async (status) => {
  const read = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json({ detail: "Fixture refusal" }, { status })
    );
  vi.stubGlobal("fetch", read);

  await expect(
    requestAccess(FIXTURE_ACCESS, FIXTURE_ORG, "A test request")
  ).rejects.toMatchObject({ status, message: "Fixture refusal" });
  expect(read).toHaveBeenCalledOnce();
});
