import QRCode from "qrcode";

const TRAILING_SLASHES = /\/+$/u;

/**
 * What an area's QR label encodes: the signed path from the API, as a link into
 * the Janitor app. The API refuses the bare area code, because anybody can guess
 * it. Without the app's address only the app's own scanner can read the label.
 */
export function labelLink(signedPath: string, appUrl?: string): string {
  return `${(appUrl ?? "").replace(TRAILING_SLASHES, "")}${signedPath}`;
}

export interface QrMatrix {
  /** One SVG path drawing every dark module, in module units. */
  path: string;
  size: number;
}

/** QR modules as a single SVG path, so labels render without injected HTML. */
export function qrMatrix(text: string): QrMatrix {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: "M" });
  const parts: string[] = [];
  for (let y = 0; y < modules.size; y++) {
    for (let x = 0; x < modules.size; x++) {
      if (modules.get(y, x)) parts.push(`M${x} ${y}h1v1h-1z`);
    }
  }
  return { path: parts.join(""), size: modules.size };
}
