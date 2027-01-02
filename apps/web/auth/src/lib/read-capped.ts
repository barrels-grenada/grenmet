/**
 * The request body as text, or null when it is larger than `limit` bytes. A
 * declared Content-Length over the limit is refused before reading; otherwise
 * the stream is read and abandoned as soon as it passes the limit.
 */
export async function readCapped(
  request: Request,
  limit: number
): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > limit) {
    return null;
  }
  if (!request.body) {
    return "";
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
