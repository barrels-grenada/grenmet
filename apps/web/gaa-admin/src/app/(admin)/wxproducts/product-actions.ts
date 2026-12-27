// Browser HTTP adapters. FastAPI owns sessions, authorization and product rules.
import {
  authoredProductsSchema,
  browserSessionSchema,
  productHistorySchema,
  wxproductsProductRevisionPdfPathProductIdSchema,
  wxproductsProductRevisionPdfPathRevisionSchema,
} from "@barrelsgd/api-client";
import type { SessionUserPublic } from "@barrelsgd/auth";
import type { ProductValues, StoredProduct } from "@barrelsgd/gms/products";
import { isProductKind } from "@barrelsgd/gms/products";
import { z } from "zod";
import {
  AccountChangedError,
  namedWriteHeaders,
} from "@/lib/page-account-client";
import { reportError } from "@/lib/report-error";
import {
  productPreviewInputSchema,
  productPreviewSchema,
  storedProductSchema,
} from "@/lib/wxproducts/api-schemas";
import {
  ANSWER_PROBLEM,
  PDF_PREVIEW_FALLBACK,
  pdfPreviewFailure,
  pdfPreviewRefusal,
} from "@/lib/wxproducts/pdf-preview-error";
import { productInputSchema } from "@/lib/wxproducts/product-input";

class ProductApiError extends Error {
  readonly status: number;
  readonly unknownFields: unknown[];

  constructor(message: string, status: number, unknownFields: unknown[] = []) {
    super(message);
    this.status = status;
    this.unknownFields = unknownFields;
  }
}

/** The fields a 422 names as unknown to this API. */
function unknownFieldsOf(body: unknown): unknown[] {
  const refusal = z
    .object({
      errors: z.array(
        z.object({ type: z.string(), loc: z.array(z.unknown()) })
      ),
    })
    .safeParse(body);
  return (refusal.data?.errors ?? [])
    .filter(({ type }) => type === "extra_forbidden")
    .map(({ loc }) => loc.at(-1));
}

function toUiValues(
  values: Record<string, string | null | undefined>
): ProductValues {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, value ?? ""])
  );
}

function toUiStoredProduct(
  product: z.infer<typeof storedProductSchema>
): StoredProduct {
  return { ...product, values: toUiValues(product.values) };
}
export async function downloadProductPdfAction(id: string, revision: number) {
  try {
    wxproductsProductRevisionPdfPathProductIdSchema.parse(id);
    wxproductsProductRevisionPdfPathRevisionSchema.positive().parse(revision);
    const response = await fetch(
      `/_backend/weather/products/${id}/revisions/${revision}/pdf`,
      {
        credentials: "same-origin",
        signal: AbortSignal.timeout(30_000),
        cache: "no-store",
        redirect: "error",
      }
    );
    if (
      !(
        response.ok &&
        response.headers.get("content-type")?.startsWith("application/pdf")
      )
    )
      throw new Error("PDF unavailable");
    const blob = await response.blob();
    return { ok: true as const, blob };
  } catch (error) {
    reportError(error, "wxproducts");
    return {
      ok: false as const,
      error:
        "Could not download this saved revision. Check your session and connection.",
    };
  }
}
async function request(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    // The status decides about a refusal: an empty 401 or a 403 page on the way to our API is
    // one too. Any other answer that cannot be read stays a failed call.
    const body: unknown =
      response.status === 401 || response.status === 403
        ? await response.json().catch(() => null)
        : await response.json();
    const detail = z.object({ detail: z.string() }).safeParse(body);
    throw new ProductApiError(
      [400, 403, 409, 422].includes(response.status) && detail.success
        ? detail.data.detail
        : "Check your session and connection, then try again.",
      response.status,
      unknownFieldsOf(body)
    );
  }
  return response.json();
}
const readSession = async () =>
  browserSessionSchema.parse(await request("/_backend/browser-session"));
function withoutActorIdentity(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const { actorId: _actorId, ...input } = raw as Record<string, unknown>;
  return input;
}

/** `user` is the account of the page: the forecast goes out under that name only. */
export async function saveProductAction(raw: unknown, user: SessionUserPublic) {
  try {
    const input = productInputSchema.safeParse(withoutActorIdentity(raw));
    if (!input.success)
      return {
        ok: false as const,
        error: "Check the product fields and try again.",
      };
    // Obtain a fresh token per mutation so account changes and session rotation cannot reuse a cached token.
    const headers = await namedWriteHeaders(user, readSession);
    const product = storedProductSchema.parse(
      await request("/_backend/weather/products", {
        method: "POST",
        headers,
        body: JSON.stringify(input.data),
      })
    );
    return { ok: true as const, product: toUiStoredProduct(product) };
  } catch (error) {
    if (error instanceof AccountChangedError)
      return { ok: false as const, error: error.message };
    reportError(error, "wxproducts");
    return {
      ok: false as const,
      error:
        error instanceof ProductApiError
          ? error.message
          : "Could not save. Check your session and connection, then try again.",
    };
  }
}
export async function loadProductsAction(
  kind?: string,
  issueDate?: string,
  offset = 0
) {
  try {
    if (kind !== undefined && !isProductKind(kind))
      return {
        ok: false as const,
        refused: false as const,
        error: "Unknown product type",
      };
    if (
      issueDate !== undefined &&
      !z.string().date().safeParse(issueDate).success
    )
      return {
        ok: false as const,
        refused: false as const,
        error: "Select a valid issue date",
      };
    if (!Number.isSafeInteger(offset) || offset < 0)
      return {
        ok: false as const,
        refused: false as const,
        error: "Invalid archive page",
      };
    const query = new URLSearchParams({ limit: "50", offset: String(offset) });
    if (kind !== undefined) query.set("kind", kind);
    if (issueDate !== undefined) query.set("issue_date", issueDate);
    const { products } = authoredProductsSchema.parse(
      await request(`/_backend/weather/products?${query}`)
    );
    return { ok: true as const, products: products.map(toUiStoredProduct) };
  } catch (error) {
    // Trying again does not help somebody who may not see them.
    if (
      error instanceof ProductApiError &&
      (error.status === 401 || error.status === 403)
    )
      return {
        ok: false as const,
        refused: true as const,
        error: error.message,
      };
    reportError(error, "wxproducts");
    return {
      ok: false as const,
      refused: false as const,
      error: "Could not load saved products. Try again.",
    };
  }
}
export async function loadProductHistoryAction(id: string) {
  try {
    if (!z.string().uuid().safeParse(id).success)
      return { ok: false as const, error: "Invalid product" };
    const { history } = productHistorySchema.parse(
      await request(`/_backend/weather/products/${id}/history`)
    );
    return { ok: true as const, history };
  } catch (error) {
    reportError(error, "wxproducts");
    return { ok: false as const, error: "Could not load revision history." };
  }
}

/**
 * A form problem found before anything is sent, in staff words: it is never
 * a connection problem (pre-demo review, 10 Nov 2026).
 */
export const FIELDS_PROBLEM =
  "Check the product fields: one or more values are not in the expected format.";

function validateFailure(error: unknown): string {
  if (error instanceof ProductApiError) return error.message;
  // The server answered, but not in the shape the client expects: not a connection problem.
  if (error instanceof z.ZodError) return ANSWER_PROBLEM;
  return "Could not validate. Check your session and connection, then try again.";
}

/** Checked in the name of `user`, the account of the page, as the save will be. */
export async function previewProductAction(
  raw: unknown,
  user: SessionUserPublic
) {
  const parsed = productPreviewInputSchema.safeParse(raw);
  if (!parsed.success) {
    reportError(parsed.error, "wxproducts");
    return { ok: false as const, error: FIELDS_PROBLEM };
  }
  try {
    const input = parsed.data;
    const headers = await namedWriteHeaders(user, readSession);
    const ask = (body: typeof input) =>
      request("/_backend/weather/products/preview", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
    // An API without `id` refuses the whole preview, and without a preview no
    // alert can go out. A preview saves nothing, so ask once more without it.
    const answer = await ask(input).catch((error: unknown) => {
      const { id, ...rest } = input;
      if (
        id &&
        error instanceof ProductApiError &&
        error.unknownFields.includes("id")
      )
        return ask(rest);
      throw error;
    });
    const preview = productPreviewSchema.parse(answer);
    return {
      ok: true as const,
      preview: {
        ...preview,
        values: toUiValues(preview.values),
        warnings: preview.warnings ?? [],
      },
    };
  } catch (error) {
    if (error instanceof AccountChangedError)
      return { ok: false as const, error: error.message };
    reportError(error, "wxproducts");
    return {
      ok: false as const,
      error: validateFailure(error),
    };
  }
}

const PREVIEW_OF_ANOTHER =
  "The preview was not made: another person is signed in now.";

/** Draft forecast rendered by FastAPI with the issued PDF layout; nothing is saved. */
export async function previewProductPdfAction(
  raw: unknown,
  user: SessionUserPublic,
  signal?: AbortSignal
) {
  const parsed = productPreviewInputSchema.safeParse(raw);
  if (!parsed.success) {
    reportError(parsed.error, "wxproducts");
    return { ok: false as const, error: FIELDS_PROBLEM };
  }
  try {
    const input = parsed.data;
    const headers = await namedWriteHeaders(
      user,
      async () => {
        const session = await readSession();
        // A preview that nobody waits for any more says nothing.
        signal?.throwIfAborted();
        return session;
      },
      { quiet: true }
    );
    const timeout = AbortSignal.timeout(30_000);
    const response = await fetch("/_backend/weather/products/preview/pdf", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      headers,
      body: JSON.stringify(input),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (
      !(
        response.ok &&
        response.headers.get("content-type")?.startsWith("application/pdf")
      )
    ) {
      // A 4xx carries the API's own reason (for example a validation message); show it.
      const refusal = pdfPreviewRefusal(
        response.status,
        await response.json().catch(() => null)
      );
      if (refusal) return { ok: false as const, error: refusal };
      reportError(
        new ProductApiError("Preview unavailable", response.status),
        "wxproducts"
      );
      return {
        ok: false as const,
        error: pdfPreviewFailure(response.status),
      };
    }
    return {
      ok: true as const,
      blob: await response.blob(),
      // Set when a sheet runs past its designed page count (Climate Bulletin).
      warning: response.headers.get("x-sheet-warning") ?? "",
    };
  } catch (error) {
    if (signal?.aborted) return { ok: false as const, aborted: true as const };
    if (error instanceof AccountChangedError)
      return { ok: false as const, error: PREVIEW_OF_ANOTHER };
    reportError(error, "wxproducts");
    if (error instanceof z.ZodError)
      return { ok: false as const, error: ANSWER_PROBLEM };
    return { ok: false as const, error: PDF_PREVIEW_FALLBACK };
  }
}
