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

export async function POST(request: Request) {
  if (!isSameOrigin(request.headers)) return refusal(403);
  const raw = await readCapped(request, 4096);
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
  try {
    const proof = await readProof({ email, restorableUntil });
    if (!proof) return refusal(400);
    const file = await authApiFetchResponse(
      getAuthConfig(),
      "/auth/closed-account/export",
      {
        method: "POST",
        redirect: "error",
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
    // Read whole first: the time limit must not cut off a slow phone's download.
    return new Response(await file.arrayBuffer(), {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": `${type}; charset=utf-8`,
        "Content-Disposition": `attachment; filename="barrels-your-data.${format}"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 404) return refusal(409);
      if ([400, 409, 429].includes(error.status))
        return refusal(error.status, error.retryAfter);
    }
    reportError(
      new Error("Closed account download failed"),
      "auth-restore-export"
    );
    return refusal(502);
  }
}
