import {
  PHOTO_EMPTY,
  PHOTO_FAILED,
  PHOTO_MAX_BYTES,
  PHOTO_NO_SESSION,
  PHOTO_NOT_SMALLER,
  PHOTO_TYPES,
  PHOTO_WRITER_HEADER,
  PHOTO_WRONG_TYPE,
} from "@/lib/photo-rules";

/** Long side and JPEG quality; the second only when the first is still too large. */
const SIZES = [
  { quality: 0.8, side: 1600 },
  { quality: 0.6, side: 1200 },
];
const PHOTO_TIMEOUT_MS = 60_000;

/** The picture, by the second way when the first one fails (a large or odd photo). */
async function picture(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  try {
    return await createImageBitmap(file);
  } catch {
    const image = new Image();
    const address = URL.createObjectURL(file);
    try {
      image.src = address;
      await image.decode();
      return image;
    } finally {
      URL.revokeObjectURL(address);
    }
  }
}

function drawn(from: ImageBitmap | HTMLImageElement, side: number) {
  const scale = Math.min(1, side / Math.max(from.width, from.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(from.width * scale));
  canvas.height = Math.max(1, Math.round(from.height * scale));
  const context = canvas.getContext("2d");
  // Without this a phone short of memory would send an empty picture.
  if (!context) throw new Error("No canvas");
  context.drawImage(from, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** A photo made smaller, or null when this browser cannot. */
async function smaller(file: Blob): Promise<Blob | null> {
  try {
    const from = await picture(file);
    try {
      for (const { quality, side } of SIZES) {
        const canvas = drawn(from, side);
        const jpeg = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/jpeg", quality)
        );
        if (jpeg && jpeg.size <= PHOTO_MAX_BYTES) return jpeg;
      }
    } finally {
      if ("close" in from) from.close();
    }
  } catch {
    // Said by the caller, when the photo cannot go as it is either.
  }
  return null;
}

/**
 * A camera photo of 3 to 8 MB made ready to go out quickly outside. One that
 * this browser cannot draw goes as it is, when FastAPI takes it like that.
 */
export async function readyPhoto(
  file: Blob
): Promise<{ photo: Blob } | { problem: string }> {
  if (file.size === 0) return { problem: PHOTO_EMPTY };
  const photo = (await smaller(file)) ?? file;
  if (!PHOTO_TYPES.includes(photo.type)) return { problem: PHOTO_WRONG_TYPE };
  return photo.size > PHOTO_MAX_BYTES
    ? { problem: PHOTO_NOT_SMALLER }
    : { photo };
}

export type SentPhoto = { id: string } | { problem: string };

/** Sends one ready photo to `/api/photos/<org>`; the answer names it from then on. */
export async function sendPhoto(
  address: string,
  photo: Blob,
  /** Who opened the page: on a shared phone somebody else can sign in meanwhile. */
  writer?: string
): Promise<SentPhoto> {
  try {
    const response = await fetch(address, {
      body: photo,
      headers: {
        "content-type": photo.type,
        ...(writer ? { [PHOTO_WRITER_HEADER]: writer } : {}),
      },
      method: "POST",
      signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS),
    });
    // It is small enough, so the Worker entry saw no session.
    if (response.status === 413) return { problem: PHOTO_NO_SESSION };
    const said = (await response.json()) as { id?: string; message?: string };
    return said.id
      ? { id: said.id }
      : { problem: said.message ?? PHOTO_FAILED };
  } catch {
    return { problem: PHOTO_FAILED };
  }
}
