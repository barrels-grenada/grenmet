// @vitest-environment jsdom
import { nhcJobSchema } from "@barrelsgd/api-client";
import { shouldReportError } from "@barrelsgd/ui/lib/report-error";
import { afterEach, expect, it, vi } from "vitest";
import { BACKGROUND_READ } from "@/lib/background-request";
import { ANN } from "@/test/signed-in";
import { nhcRequest } from "./nhc-api";

const NOT_DONE = /another person is signed in now/u;
afterEach(() => vi.unstubAllGlobals());
it.each([403, 422, 503])(
  "retains HTTP %i for the shared error-reporting rule",
  async (status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("{}", { status }))
    );
    const error = await nhcRequest("editions", nhcJobSchema).catch(
      (caught: unknown) => caught
    );
    expect(error).toMatchObject({ status });
    expect(shouldReportError(error)).toBe(status >= 500);
  }
);
it("retains a signed-out session response and sends no mutation", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 401 }));
  vi.stubGlobal("fetch", fetch);
  await expect(
    nhcRequest("pulls", nhcJobSchema, {
      payload: { families: ["marine"] },
      user: ANN,
    })
  ).rejects.toMatchObject({ status: 401 });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    "/_backend/browser-session",
    expect.objectContaining({ credentials: "same-origin", redirect: "error" })
  );
});

it("asks for a pull in the name of the account of the page only", async () => {
  const session = (userId: string) =>
    Response.json({ csrfToken: "proof", userId });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(session("11111111-1111-4111-8111-111111111111"))
    .mockResolvedValueOnce(session(ANN.id))
    .mockResolvedValueOnce(new Response("{}", { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const ask = () =>
    nhcRequest("pulls", nhcJobSchema, { payload: {}, user: ANN }).catch(
      (caught: unknown) => caught
    );

  const refused = await ask();
  expect(refused).toMatchObject({ message: expect.stringMatching(NOT_DONE) });
  expect(shouldReportError(refused)).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);

  await ask();
  expect(fetch.mock.calls[2]?.[1]).toMatchObject({
    headers: { "X-CSRF-Token": "proof", "x-page-account": ANN.id },
    method: "POST",
  });
});

it("says of a read by the clock only that it is no activity", async () => {
  const fetch = vi.fn(async () => new Response("{}", { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  await nhcRequest("jobs/1", nhcJobSchema, { headers: BACKGROUND_READ }).catch(
    () => undefined
  );
  await nhcRequest("editions", nhcJobSchema).catch(() => undefined);
  expect(fetch.mock.calls).toMatchObject([
    [expect.any(String), { headers: BACKGROUND_READ }],
    [expect.any(String), { headers: {} }],
  ]);
  expect(fetch.mock.calls[1]?.[1 as never]).toHaveProperty("headers", {});
});
