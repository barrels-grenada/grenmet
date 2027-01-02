import type { PersonalExportWithProof } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetchResponse, isSameOrigin } from "@barrelsgd/auth/server";
import { z } from "zod";
import { getAuthConfig } from "@/lib/auth-config";
import { readProof } from "@/lib/closed-account-cookie";
import { readCapped } from "@/lib/read-capped";
import { reportError } from "@/lib/report-error";

const choice = z.object({
  email: z.string().max(255),
  restorableUntil: z.string().max(64),
  format: z.enum(["json", "html"]),
});

function refusal(status: number, retryAfter?: string) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (retryAfter) headers.set("Retry-After", retryAfter);
  return new Response(null, { status, headers });
}

function apiRefusal(status: number, retryAfter?: string) {
  // An erased account is rare here; a 404 can also mean that the API lacks the route.
  if (status === 404) {
    reportError(
      new Error("Closed account download not found"),
      "auth-restore-export"
    );
  }
  return refusal(status, retryAfter);
}

export async function POST(request: Request) {
  if (!isSameOrigin(request.headers)) return refusal(403);
  let raw: string | null | undefined;
  try {
    raw = await readCapped(request, 4096);
    if (raw === null) return refusal(413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return refusal(422);
    }
    const input = choice.safeParse(body);
    if (!input.success) return refusal(422);
    const { email, restorableUntil, format } = input.data;
    const proof = await readProof({ email, restorableUntil });
    if (!proof) return refusal(400);
    const file = await authApiFetchResponse(
      getAuthConfig(),
      "/auth/closed-account/export",
      {
        method: "POST",
        redirect: "error",
        signal: request.signal,
        body: { proof, format } satisfies PersonalExportWithProof,
      }
    );
    const type = format === "html" ? "text/html" : "application/json";
    if (
      file.headers.get("content-type")?.split(";")[0] !== type ||
      !file.headers.get("content-disposition")?.startsWith("attachment;")
    ) {
      reportError(new Error("Invalid attachment"), "auth-restore-export");
      return refusal(502);
    }
    // Buffer the API response so its time limit does not apply to delivery.
    return new Response(await file.arrayBuffer(), {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": `${type}; charset=utf-8`,
        "Content-Disposition": `attachment; filename="barrels-your-data.${format}"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    // Node can report a reset from the incoming body stream separately.
    if (
      request.signal.aborted &&
      (error === request.signal.reason ||
        (error instanceof Error &&
          (error.name === "AbortError" ||
            (raw === undefined &&
              "code" in error &&
              error.code === "ECONNRESET"))))
    ) {
      return refusal(499);
    }
    if (isAuthApiError(error) && [400, 404, 409, 429].includes(error.status)) {
      return apiRefusal(error.status, error.retryAfter);
    }
    reportError(
      new Error("Closed account download failed"),
      "auth-restore-export"
    );
    return refusal(502);
  }
}
