import "server-only";

import {
  fileAccessSchema,
  storageCompleteUpload,
  storageCreateUpload,
  storageGetFile,
  storedFileSchema,
  uploadTicketSchema,
} from "@barrelsgd/api-client";
import { membershipFor } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";

/** The purposes FastAPI keeps photos under (`storage/uploads.py`). */
export const PHOTO_PURPOSES = {
  inspections: "inspection-photo",
  tenancies: "tenancy-document",
  workorders: "workorder-photo",
} as const;
export type PhotoProduct = keyof typeof PHOTO_PURPOSES;

const STORE_TIMEOUT_MS = 30_000;

async function organisationOf(token: string, slug: string) {
  const membership = await membershipFor(token, slug);
  if (!membership) throw new OpsApiError(404);
  return membership.organisation.id;
}

/**
 * Keeps one photo and returns its id. FastAPI decides from its size and type
 * before anything is stored. The bytes go through this server, so the pages need no other address in their policy (`connect-src`)
 * and the storage no rule for this site.
 */
export async function keepPhoto(
  token: string,
  slug: string,
  photo: {
    bytes: Uint8Array<ArrayBuffer>;
    product: PhotoProduct;
    type: string;
  }
): Promise<string> {
  const orgId = await organisationOf(token, slug);
  const ticket = await orgRequest(token, orgId, uploadTicketSchema, (client) =>
    storageCreateUpload({
      body: {
        app: photo.product,
        content_type: photo.type,
        purpose: PHOTO_PURPOSES[photo.product],
        size_bytes: photo.bytes.byteLength,
      },
      client,
    }).unwrap()
  );
  const stored = await fetch(ticket.url, {
    body: photo.bytes,
    headers: ticket.headers,
    method: "PUT",
    signal: AbortSignal.timeout(STORE_TIMEOUT_MS),
  });
  if (!stored.ok) throw new Error(`Storage answered ${stored.status}`);
  const file = await orgRequest(token, orgId, storedFileSchema, (client) =>
    storageCompleteUpload({
      client,
      path: { upload_id: ticket.id },
    }).unwrap()
  );
  return file.id;
}

/** The stored photo itself; FastAPI decides who may read it. */
export async function readPhoto(
  token: string,
  slug: string,
  id: string
): Promise<Response> {
  const orgId = await organisationOf(token, slug);
  const path = { file_id: safeId(id) };
  const { url } = await orgRequest(token, orgId, fileAccessSchema, (client) =>
    storageGetFile({ client, path }).unwrap()
  );
  return await fetch(url, { signal: AbortSignal.timeout(STORE_TIMEOUT_MS) });
}
