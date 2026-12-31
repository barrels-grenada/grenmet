/** The largest picture the API takes, in bytes. */
export const SIGNATURE_MAX_BYTES = 256_000;
const PREFIX = "data:image/png;base64,";

/** What is wrong with a picture before it is sent, or null. The API checks the picture itself. */
export function signatureProblem(image: string): string | null {
  if (!image.startsWith(PREFIX)) {
    return "Draw your signature, or choose a PNG picture of it.";
  }
  const bytes = ((image.length - PREFIX.length) * 3) / 4;
  return bytes > SIGNATURE_MAX_BYTES
    ? "This picture is too large. Choose one under 250 KB."
    : null;
}
