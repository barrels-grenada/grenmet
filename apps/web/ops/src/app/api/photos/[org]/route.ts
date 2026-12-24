import { NextResponse } from "next/server";
import { OpsApiError } from "@/lib/api";
import {
  PHOTO_FAILED,
  PHOTO_MAX_BYTES,
  PHOTO_TOO_LARGE,
  PHOTO_TYPES,
  PHOTO_WRONG_TYPE,
} from "@/lib/photo-rules";
import type { PhotoProduct } from "@/lib/photos";
import { keepPhoto, PHOTO_PURPOSES } from "@/lib/photos";
import { isSameOrigin } from "@/lib/request-guards";
import { getSession } from "@/lib/session";

export const dynamic = "force-dynamic";

function answer(status: number, body: { id: string } | { message: string }) {
  return NextResponse.json(body, {
    headers: { "Cache-Control": "no-store" },
    status,
  });
}

/** Exactly the bytes that were declared: more are never kept in memory. */
async function readExactly(request: Request, size: number) {
  const bytes = new Uint8Array(size);
  let filled = 0;
  for await (const chunk of request.body ?? []) {
    if (filled + chunk.byteLength > size) throw new Error("Longer than said");
    bytes.set(chunk, filled);
    filled += chunk.byteLength;
  }
  if (filled !== size) throw new Error("Shorter than said");
  return bytes;
}

/** What the API's refusal means to the person. */
function refused(error: OpsApiError) {
  if (error.status === 401) {
    return answer(401, { message: "Your session ended. Sign in again." });
  }
  const message =
    error.status === 429
      ? "Too many photos in a short time. Wait a minute, then try again."
      : (error.detail ?? PHOTO_FAILED);
  return answer(error.status, { message });
}

/**
 * Keep one photo; the body is the photo. `proxy.ts` leaves this address out,
 * because it would cut the body at the cap of the forms, so the checks it makes
 * are made here: this site only, and a signed-in person.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  if (!isSameOrigin(request.headers)) {
    return answer(403, { message: PHOTO_FAILED });
  }
  const session = await getSession();
  if (!session) {
    return answer(401, { message: "Your session ended. Sign in again." });
  }
  const product = new URL(request.url).searchParams.get("product") ?? "";
  const type = request.headers.get("content-type") ?? "";
  const size = Number(request.headers.get("content-length"));
  if (!(Object.hasOwn(PHOTO_PURPOSES, product) && PHOTO_TYPES.includes(type))) {
    return answer(422, { message: PHOTO_WRONG_TYPE });
  }
  if (!Number.isInteger(size) || size <= 0) {
    return answer(411, { message: PHOTO_FAILED });
  }
  if (size > PHOTO_MAX_BYTES) return answer(413, { message: PHOTO_TOO_LARGE });
  const { org } = await params;
  try {
    const id = await keepPhoto(
      session.accessToken,
      org,
      { product: product as PhotoProduct, size, type },
      () => readExactly(request, size)
    );
    return answer(201, { id });
  } catch (error) {
    return error instanceof OpsApiError
      ? refused(error)
      : answer(502, { message: PHOTO_FAILED });
  }
}
