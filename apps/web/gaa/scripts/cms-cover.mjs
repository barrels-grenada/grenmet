import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const local = createRequire(import.meta.url);
const next = createRequire(local.resolve("next/package.json"));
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
  )
    throw new Error("exceeds 8 MiB or has no body");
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

export async function readCover(origin, { url, alt, credit }, get) {
  if (!URL.canParse(url, origin)) throw new Error("address is unreadable");
  const address = new URL(url, origin);
  if (address.username || address.password || address.origin !== origin)
    throw new Error("must be on the CMS origin without a sign-in");
  const response = await get(address);
  const format = FORMATS.get(
    response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
  );
  if (!format) throw new Error("has an unsupported image type");
  const input = await readBytes(response);
  const sharp = next("sharp");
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
