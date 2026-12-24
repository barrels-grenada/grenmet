import {
  PHOTO_FAILED,
  PHOTO_MAX_BYTES,
  PHOTO_TOO_LARGE,
  PHOTO_TYPES,
  PHOTO_WRONG_TYPE,
} from "@/lib/photo-rules";

const LONG_SIDE = 1600;
const QUALITY = 0.8;
const PHOTO_TIMEOUT_MS = 60_000;

/**
 * A camera photo made smaller (long side 1600 px, JPEG), so that it goes out
 * quickly outside. A photo this browser cannot draw goes as it is.
 */
async function smaller(file: Blob): Promise<Blob> {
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
    return jpeg ?? file;
  } catch {
    return file;
  }
}

export type SentPhoto = { id: string } | { problem: string };

/** Sends one photo to `/api/photos/<org>`; the answer names it from then on. */
export async function sendPhoto(
  address: string,
  file: Blob
): Promise<SentPhoto> {
  const photo = await smaller(file);
  if (!PHOTO_TYPES.includes(photo.type)) return { problem: PHOTO_WRONG_TYPE };
  if (photo.size > PHOTO_MAX_BYTES) return { problem: PHOTO_TOO_LARGE };
  try {
    const response = await fetch(address, {
      body: photo,
      headers: { "content-type": photo.type },
      method: "POST",
      signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS),
    });
    // The Worker entry refuses in plain text, before the route is asked.
    if (response.status === 413) return { problem: PHOTO_TOO_LARGE };
    const said = (await response.json()) as { id?: string; message?: string };
    return said.id
      ? { id: said.id }
      : { problem: said.message ?? PHOTO_FAILED };
  } catch {
    return { problem: PHOTO_FAILED };
  }
}
