import { isRequestBodyLimitError } from "@barrelsgd/ui/lib/request-body-limit";
import { NextResponse } from "next/server";
import { OpsApiError } from "@/lib/api";
import {
  PHOTO_EMPTY,
  PHOTO_FAILED,
  PHOTO_MAX_BYTES,
  PHOTO_NO_SESSION,
  PHOTO_OTHER_PERSON,
  PHOTO_OUT_OF_DATE,
  PHOTO_TOO_LARGE,
  PHOTO_TYPES,
  PHOTO_WRITER_HEADER,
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

/** The body, or null as soon as it passes the limit. */
async function readCapped(request: Request) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > PHOTO_MAX_BYTES) return null;
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/** What the API's refusal means to the person. */
function refused(error: OpsApiError) {
  if (error.status === 401) {
    return answer(401, { message: PHOTO_NO_SESSION });
  }
  // The limit of a day comes with its own words, the one of a minute without.
  const message =
    error.detail ??
    (error.status === 429
      ? "Too many photos in a short time. Wait a minute, then try again."
      : PHOTO_FAILED);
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
    return answer(401, { message: PHOTO_NO_SESSION });
  }
  // As `handleAction` does for a form: nothing is saved in another person's name.
  const writer = request.headers.get(PHOTO_WRITER_HEADER);
  if (!writer) return answer(422, { message: PHOTO_OUT_OF_DATE });
  if (writer !== session.userId) {
    return answer(403, { message: PHOTO_OTHER_PERSON });
  }
  const product = new URL(request.url).searchParams.get("product") ?? "";
  const type = request.headers.get("content-type") ?? "";
  if (!(Object.hasOwn(PHOTO_PURPOSES, product) && PHOTO_TYPES.includes(type))) {
    return answer(422, { message: PHOTO_WRONG_TYPE });
  }
  const { org } = await params;
  try {
    const bytes = await readCapped(request);
    if (!bytes) return answer(413, { message: PHOTO_TOO_LARGE });
    if (bytes.byteLength === 0) return answer(422, { message: PHOTO_EMPTY });
    const id = await keepPhoto(session.accessToken, org, {
      bytes,
      product: product as PhotoProduct,
      type,
    });
    return answer(201, { id });
  } catch (error) {
    // The Worker entry stops a body without a declared size while it is read.
    if (isRequestBodyLimitError(error)) {
      return answer(413, { message: PHOTO_TOO_LARGE });
    }
    return error instanceof OpsApiError
      ? refused(error)
      : answer(502, { message: PHOTO_FAILED });
  }
}
