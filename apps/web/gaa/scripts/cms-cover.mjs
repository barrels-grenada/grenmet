import { createHash } from "node:crypto";
import sharp from "sharp";

const COVER_TIMEOUT_MS = 5000;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;
const FORMATS = new Map([
  ["image/jpeg", "jpeg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
  ["image/avif", "heif"],
]);

async function readBytes(response) {
  if (
    !response.body ||
    Number(response.headers.get("content-length")) > MAX_BYTES
  ) {
    await response.body?.cancel();
    throw new Error("exceeds 8 MiB or has no body");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > MAX_BYTES) throw new Error("exceeds 8 MiB");
      chunks.push(value);
    }
    return Buffer.concat(chunks, length);
  } finally {
    await reader.cancel();
  }
}

export class CoverAddressError extends Error {}

export function coverAddress(origin, url, base = origin) {
  if (!URL.canParse(url, base)) throw new Error("address is unreadable");
  const address = new URL(url, base);
  if (address.username || address.password || address.origin !== origin)
    throw new CoverAddressError("must be on the CMS origin without a sign-in");
  return address;
}

export async function readCover(origin, { url, alt, credit }) {
  const address = coverAddress(origin, url);
  const response = await fetch(address, {
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(COVER_TIMEOUT_MS),
  }).catch(() => {
    throw new Error("could not be fetched (connection or timeout)");
  });
  if (!response.ok) {
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      coverAddress(origin, location, address);
      throw new Error("answered with a redirect");
    }
    throw new Error(`answered HTTP ${response.status}`);
  }
  const format = FORMATS.get(
    response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
  );
  if (!format) {
    await response.body?.cancel();
    throw new Error("has an unsupported image type");
  }
  const input = await readBytes(response);
  const image = sharp(input, {
    limitInputPixels: MAX_PIXELS,
    failOn: "warning",
  });
  const meta = await image.metadata().catch(() => null);
  if (
    meta?.format !== format ||
    (format === "heif" && meta.compression !== "av1")
  )
    throw new Error("is not a decodable image of the stated type");
  // Decode all pixels of the visible frame and remove source metadata.
  const { data, info } = await image
    .autoOrient()
    .resize({
      width: 1600,
      height: 1600,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp()
    .toBuffer({ resolveWithObject: true })
    .catch(() => {
      throw new Error("cannot be decoded within the image limits");
    });
  if (data.length > MAX_BYTES)
    throw new Error("exceeds 8 MiB after conversion");
  const name = `${createHash("sha256").update(data).digest("hex").slice(0, 32)}.webp`;
  return {
    name,
    bytes: data,
    cover: {
      src: `/cms-news/${name}`,
      alt,
      credit,
      width: info.width,
      height: info.height,
    },
  };
}
