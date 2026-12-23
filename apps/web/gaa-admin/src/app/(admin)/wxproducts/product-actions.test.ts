import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reportError } from "@/lib/report-error";
import {
  ANSWER_PROBLEM,
  PDF_PREVIEW_FALLBACK,
  pdfPreviewServerError,
} from "@/lib/wxproducts/pdf-preview-error";
import {
  downloadProductPdfAction,
  FIELDS_PROBLEM,
  loadProductHistoryAction,
  loadProductsAction,
  previewProductAction,
  previewProductPdfAction,
  saveProductAction,
} from "./product-actions";

vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const fetcher = vi.fn();
const id = "7d517fe0-a25b-4f12-a2b4-eaaed8116010";
const input = {
  id,
  expectedRevision: 0,
  kind: "marine",
  values: {},
  action: "draft",
  changeSummary: "",
  reviewed: false,
};
beforeEach(() => {
  fetcher.mockReset();
  vi.mocked(reportError).mockClear();
  vi.stubGlobal("fetch", fetcher);
});
afterEach(() => vi.unstubAllGlobals());
it("obtains CSRF proof and sends a cookie-authenticated mutation without actor identity", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ userId: id, csrfToken: "proof" }))
    .mockResolvedValueOnce(
      Response.json({
        id,
        kind: "marine",
        values: {},
        revision: 1,
        publishedRevision: null,
        updatedAt: "2026-09-17T12:00:00Z",
      })
    );
  expect((await saveProductAction({ ...input, actorId: "forged" })).ok).toBe(
    true
  );
  expect(fetcher.mock.calls[0]?.[0]).toBe("/_backend/browser-session");
  expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
    credentials: "same-origin",
    cache: "no-store",
    method: "POST",
    headers: { "X-CSRF-Token": "proof" },
  });
  expect(JSON.parse(fetcher.mock.calls[1]?.[1]?.body)).toEqual(input);
});
it("does not write when session validation fails", async () => {
  fetcher.mockResolvedValue(
    Response.json({ detail: "Sign in again" }, { status: 401 })
  );
  expect((await saveProductAction(input)).ok).toBe(false);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it("surfaces revision conflicts without retrying writes", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ userId: id, csrfToken: "proof" }))
    .mockResolvedValueOnce(
      Response.json({ detail: "Reload the newer revision" }, { status: 409 })
    );
  expect(await saveProductAction(input)).toEqual({
    ok: false,
    error: "Reload the newer revision",
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("loads products and history using backend contracts", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ products: [] }))
    .mockResolvedValueOnce(Response.json({ history: [] }));
  expect(await loadProductsAction("marine", "2026-09-17")).toEqual({
    ok: true,
    products: [],
  });
  expect(await loadProductHistoryAction(id)).toEqual({ ok: true, history: [] });
});
it("rejects invalid inputs without a request", async () => {
  expect((await loadProductsAction("unknown", "2026-09-17")).ok).toBe(false);
  expect((await loadProductHistoryAction("../other")).ok).toBe(false);
  expect((await saveProductAction({ ...input, expectedRevision: -1 })).ok).toBe(
    false
  );
  expect(fetcher).not.toHaveBeenCalled();
});

it("marks a refusal of the saved products, for 401 as well as 403", async () => {
  fetcher.mockResolvedValueOnce(
    Response.json({ detail: "Sign in again" }, { status: 401 })
  );
  expect((await loadProductsAction()).refused).toBe(true);
});

it.each([
  ["an empty 401", () => new Response(null, { status: 401 })],
  [
    "a 403 page that is no answer of our API",
    () => new Response("<html>Forbidden</html>", { status: 403 }),
  ],
])("takes %s as a refusal too", async (_what, answer) => {
  fetcher.mockResolvedValueOnce(answer());
  expect(await loadProductsAction()).toMatchObject({
    ok: false,
    refused: true,
  });
  expect(reportError).not.toHaveBeenCalled();
});

it("says why somebody may not see the saved products, instead of asking to try again", async () => {
  const detail = "You need an eligible staff grade for weather products";
  fetcher.mockResolvedValueOnce(Response.json({ detail }, { status: 403 }));
  expect(await loadProductsAction()).toEqual({
    error: detail,
    ok: false,
    refused: true,
  });
  expect(reportError).not.toHaveBeenCalled();
  fetcher.mockResolvedValueOnce(Response.json({ detail }, { status: 503 }));
  expect(await loadProductsAction()).toEqual({
    error: "Could not load saved products. Try again.",
    ok: false,
    refused: false,
  });
  expect(reportError).toHaveBeenCalledOnce();
});

it("requests an archive page without kind or date restrictions", async () => {
  fetcher.mockResolvedValueOnce(Response.json({ products: [] }));
  expect(await loadProductsAction(undefined, undefined, 50)).toEqual({
    ok: true,
    products: [],
  });
  expect(fetcher.mock.calls[0]?.[0]).toBe(
    "/_backend/weather/products?limit=50&offset=50"
  );
});

it("previews through FastAPI and preserves normalized values and errors", async () => {
  const preview = {
    kind: "morning",
    values: { issuedAt: "2026-09-17T07:00" },
    errors: ["Complete the forecast"],
    checked_at: "2026-09-17T12:00:00Z",
  };
  fetcher
    .mockResolvedValueOnce(Response.json({ userId: id, csrfToken: "proof" }))
    .mockResolvedValueOnce(Response.json(preview));
  expect(
    await previewProductAction({
      kind: "morning",
      values: {},
      expectedRevision: 0,
      changeSummary: "",
    })
  ).toEqual({ ok: true, preview: { ...preview, warnings: [] } });
  expect(fetcher.mock.calls[1]?.[0]).toBe("/_backend/weather/products/preview");
  expect(fetcher.mock.calls[1]?.[1]?.headers["X-CSRF-Token"]).toBe("proof");
});
it("sends the alert id and keeps number warnings", async () => {
  const request = {
    id,
    kind: "flood",
    values: { bulletinNumber: "3" },
    expectedRevision: 1,
    changeSummary: "Updated",
  };
  const preview = {
    kind: request.kind,
    values: request.values,
    errors: [],
    warnings: ["Check the number of this one."],
    checked_at: "2026-11-09T16:00:00Z",
  };
  fetcher
    .mockResolvedValueOnce(Response.json({ userId: id, csrfToken: "proof" }))
    .mockResolvedValueOnce(Response.json(preview));
  expect(await previewProductAction(request)).toEqual({ ok: true, preview });
  expect(JSON.parse(fetcher.mock.calls[1]?.[1]?.body)).toEqual(request);
});
it("previews without the alert id when the API refuses it", async () => {
  const request = {
    id,
    kind: "flood",
    values: { bulletinNumber: "3" },
    expectedRevision: 1,
    changeSummary: "",
  };
  const { id: _id, ...withoutId } = request;
  // An API from before the number check: `id` is an unknown field.
  fetcher.mockImplementation((path: string, init?: RequestInit) => {
    if (path.endsWith("browser-session"))
      return Promise.resolve(Response.json({ userId: id, csrfToken: "proof" }));
    const body = JSON.parse(String(init?.body));
    return Promise.resolve(
      "id" in body
        ? Response.json(
            {
              detail: "Request validation failed",
              errors: [
                {
                  type: "extra_forbidden",
                  loc: ["body", "flood", "id"],
                  msg: "Extra inputs are not permitted",
                },
              ],
            },
            { status: 422 }
          )
        : Response.json({
            kind: body.kind,
            values: body.values,
            errors: [],
            checked_at: "2026-11-09T16:00:00Z",
          })
    );
  });
  expect(await previewProductAction(request)).toMatchObject({
    ok: true,
    preview: { values: { bulletinNumber: "3" }, warnings: [] },
  });
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(JSON.parse(fetcher.mock.calls[2]?.[1]?.body)).toEqual(withoutId);
});
it.each([422, 503])(
  "asks once when a preview is refused with %i for another reason",
  async (status) => {
    fetcher.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith("browser-session")
          ? Response.json({ userId: id, csrfToken: "proof" })
          : Response.json({ detail: "No" }, { status })
      )
    );
    const result = await previewProductAction({
      id,
      kind: "flood",
      values: {},
      expectedRevision: 0,
      changeSummary: "",
    });
    expect(result.ok).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
  }
);
it("does not provide a valid preview during an outage", async () => {
  fetcher.mockRejectedValue(new Error("offline"));
  expect(
    (
      await previewProductAction({
        kind: "morning",
        values: {},
        expectedRevision: 0,
        changeSummary: "",
      })
    ).ok
  ).toBe(false);
});

const pdfInput = {
  kind: "morning",
  values: {},
  expectedRevision: 0,
  changeSummary: "",
};
it("shows the API's own reason when a PDF preview is refused (4xx)", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ userId: id, csrfToken: "proof" }))
    .mockResolvedValueOnce(
      Response.json({ detail: "Weather forecast is required" }, { status: 422 })
    );
  expect(await previewProductPdfAction(pdfInput)).toEqual({
    ok: false,
    error: "Weather forecast is required",
  });
  expect(reportError).not.toHaveBeenCalled();
});
it("says the server could not render the PDF, with its status, and reports it", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ userId: id, csrfToken: "proof" }))
    .mockResolvedValueOnce(
      Response.json({ detail: "database offline" }, { status: 500 })
    );
  expect(await previewProductPdfAction(pdfInput)).toEqual({
    ok: false,
    error: pdfPreviewServerError(500),
  });
  expect(reportError).toHaveBeenCalledTimes(1);
});
it("tells the person their session ended on a 401 with no reason", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ userId: id, csrfToken: "proof" }))
    .mockResolvedValueOnce(new Response("", { status: 401 }));
  expect(await previewProductPdfAction(pdfInput)).toEqual({
    ok: false,
    error: "Your session has ended. Sign in again.",
  });
});
it("uses neutral wording for a 413 with no reason", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ userId: id, csrfToken: "proof" }))
    .mockResolvedValueOnce(new Response("", { status: 413 }));
  expect(await previewProductPdfAction(pdfInput)).toEqual({
    ok: false,
    error: "The preview could not be shown (error 413). Try again.",
  });
});
it("uses neutral wording when a 200 is not a PDF", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ userId: id, csrfToken: "proof" }))
    .mockResolvedValueOnce(new Response("<html>", { status: 200 }));
  expect(await previewProductPdfAction(pdfInput)).toEqual({
    ok: false,
    error: "The preview could not be shown (error 200). Try again.",
  });
});
it("says a wrong-shaped session reply is not a connection problem (PDF)", async () => {
  fetcher.mockResolvedValueOnce(Response.json({ nope: true }));
  expect(await previewProductPdfAction(pdfInput)).toEqual({
    ok: false,
    error: ANSWER_PROBLEM,
  });
});
it("says a reply in the wrong shape is not a connection problem", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ userId: id, csrfToken: "proof" }))
    .mockResolvedValueOnce(Response.json({ unexpected: true }));
  expect(
    await previewProductAction({
      kind: "morning",
      values: {},
      expectedRevision: 0,
      changeSummary: "",
    })
  ).toEqual({ ok: false, error: ANSWER_PROBLEM });
  expect(reportError).toHaveBeenCalledTimes(1);
});
it("keeps the generic message and reports a network failure", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ userId: id, csrfToken: "proof" }))
    .mockRejectedValueOnce(new TypeError("Failed to fetch"));
  expect(await previewProductPdfAction(pdfInput)).toEqual({
    ok: false,
    error: PDF_PREVIEW_FALLBACK,
  });
  expect(reportError).toHaveBeenCalledTimes(1);
});
it("says a form problem is in the fields, not the connection, and sends nothing", async () => {
  expect(await previewProductPdfAction({ kind: "not-a-kind" })).toEqual({
    ok: false,
    error: FIELDS_PROBLEM,
  });
  expect(await previewProductAction({ kind: "not-a-kind" })).toEqual({
    ok: false,
    error: FIELDS_PROBLEM,
  });
  expect(FIELDS_PROBLEM).not.toContain("connection");
  expect(reportError).toHaveBeenCalledTimes(2);
  expect(fetcher).not.toHaveBeenCalled();
});

it("downloads a saved PDF through the authenticated backend proxy", async () => {
  fetcher.mockResolvedValue(
    new Response("%PDF-test", {
      headers: { "content-type": "application/pdf" },
    })
  );
  const result = await downloadProductPdfAction(id, 2);
  expect(result.ok).toBe(true);
  expect(fetcher).toHaveBeenCalledWith(
    `/_backend/weather/products/${id}/revisions/2/pdf`,
    expect.objectContaining({
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    })
  );
});
it("does not download an error response as a PDF", async () => {
  fetcher.mockResolvedValue(
    Response.json({ detail: "Unauthorized" }, { status: 401 })
  );
  expect((await downloadProductPdfAction(id, 2)).ok).toBe(false);
});
