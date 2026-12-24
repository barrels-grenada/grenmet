// One photo's way to the server (the existing janitorial photo route, #3225):
// ask where to put it, send the bytes straight to storage, tell the API it
// arrived, then attach it to the visit or report. Each step answers for itself,
// so a job that has finished the upload remembers the file id and attaches next.

import {
  janitorialAttachProblemPhoto,
  janitorialAttachProblemPhotoResponseSchema,
  janitorialAttachVisitPhoto,
  janitorialAttachVisitPhotoResponseSchema,
  janitorialPhotoUploadSetup,
  janitorialPhotoUploadSetupResponseSchema,
  storageCompleteUpload,
  storageCompleteUploadResponseSchema,
  storageCreateUpload,
  storageCreateUploadResponseSchema,
} from "@barrelsgd/api-client";
import type { SessionCaller } from "@barrelsgd/pwa-kit/lib/owner-call";
import type { Outcome, Problem } from "@/lib/problems";
import {
  detailOf,
  invalidResponse,
  isHttpError,
  problemOf,
} from "@/lib/problems";

const ORGANISATION_HEADER = "X-Barrels-Organisation";
const REQUEST_TIMEOUT_MS = 15_000;
const SEND_TIMEOUT_MS = 60_000;
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const LONG_SIDE = 1600;
const QUALITY = 0.8;

export interface PhotoSetup {
  readonly organisationId: string | null;
  readonly ready: boolean;
}

/** Whether photo proof is set up for this cleaner's company (check first, #2893). */
export async function loadPhotoSetup(
  session: SessionCaller
): Promise<Outcome<PhotoSetup>> {
  try {
    const data = await session.call(async () => {
      const response = await janitorialPhotoUploadSetup({
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return response.data;
    });
    const parsed = janitorialPhotoUploadSetupResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch {
    // Photos are optional: not knowing the setup just hides them. Nothing to report.
    return { ok: false, problem: { kind: "failed" } };
  }
}

/**
 * Shrinks a camera photo before it is kept or sent (the long side to 1600 px, as a
 * JPEG), so a few photos fit on the phone and go out quickly. A browser that
 * cannot decode it keeps the original when it is a type the API accepts.
 * Returns null for a file that is not usable.
 */
export async function preparePhoto(file: Blob): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(
      1,
      LONG_SIDE / Math.max(bitmap.width, bitmap.height)
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas
      .getContext("2d")
      ?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const jpeg = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", QUALITY)
    );
    if (jpeg) {
      return jpeg;
    }
  } catch {
    // Fall through to the original file.
  }
  return ALLOWED_TYPES.includes(file.type) ? file : null;
}

/** A failed byte transfer: false when sending again can never help. */
export class SendRefused extends Error {
  readonly retryable: boolean;
  constructor(retryable: boolean) {
    super("The photo was not accepted.");
    this.name = "SendRefused";
    this.retryable = retryable;
  }
}

/** What a failed photo step means; the sender decides which are final. */
function photoFailure(error: unknown, area: string): Problem {
  if (error instanceof SendRefused) {
    return error.retryable ? { kind: "no-signal" } : { kind: "photo-refused" };
  }
  if (isHttpError(error)) {
    const detail = detailOf(error.data);
    if (error.status === 409) {
      if (detail.includes("already attached")) {
        return { kind: "photo-attached" };
      }
      return detail.includes("At most")
        ? { kind: "photo-limit" }
        : { kind: "photo-unavailable" };
    }
    if ([403, 404, 422].includes(error.status)) {
      return { kind: "photo-refused" };
    }
  }
  return problemOf(error, area);
}

/** Steps 1 to 3: returns the stored file's id. */
export async function uploadPhoto(
  session: SessionCaller,
  organisationId: string,
  blob: Blob
): Promise<Outcome<string>> {
  try {
    const headers = { [ORGANISATION_HEADER]: organisationId };
    const ticketData = await session.call(async () => {
      const response = await storageCreateUpload({
        body: {
          app: "janitorial",
          purpose: "janitorial-photo",
          content_type: blob.type,
          size_bytes: blob.size,
        },
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return response.data;
    });
    const ticket = storageCreateUploadResponseSchema.safeParse(ticketData);
    if (!ticket.success) {
      throw invalidResponse();
    }
    // Through the session too, though storage needs no token from it: the ticket may
    // have come after somebody else took over, and then the bytes stay here.
    const sent = await session.call(() =>
      fetch(
        new Request(ticket.data.url, {
          method: "PUT",
          headers: ticket.data.headers,
          body: blob,
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        })
      )
    );
    if (!sent.ok) {
      // An expired ticket (403) or a busy store is tried again from the start;
      // another client error is final.
      const final =
        sent.status >= 400 &&
        sent.status < 500 &&
        ![403, 408, 429].includes(sent.status);
      throw new SendRefused(!final);
    }
    const storedData = await session.call(async () => {
      const response = await storageCompleteUpload({
        headers,
        path: { upload_id: ticket.data.id },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return response.data;
    });
    const stored = storageCompleteUploadResponseSchema.safeParse(storedData);
    if (!stored.success) {
      throw invalidResponse();
    }
    return { ok: true, value: stored.data.id };
  } catch (error) {
    return { ok: false, problem: photoFailure(error, "janitor-photo-upload") };
  }
}

/** Step 4: attaches a stored file to a visit or a report. */
export async function attachPhoto(
  session: SessionCaller,
  target: { readonly kind: "visit" | "problem"; readonly id: string },
  fileId: string
): Promise<Outcome<true>> {
  try {
    const data = await session.call(async () => {
      const response =
        target.kind === "visit"
          ? await janitorialAttachVisitPhoto({
              body: { fileId },
              path: { visit_id: target.id },
              signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            })
          : await janitorialAttachProblemPhoto({
              body: { fileId },
              path: { problem_id: target.id },
              signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
      return response.data;
    });
    const schema =
      target.kind === "visit"
        ? janitorialAttachVisitPhotoResponseSchema
        : janitorialAttachProblemPhotoResponseSchema;
    if (!schema.safeParse(data).success) {
      throw invalidResponse();
    }
    return { ok: true, value: true };
  } catch (error) {
    return { ok: false, problem: photoFailure(error, "janitor-photo-attach") };
  }
}
