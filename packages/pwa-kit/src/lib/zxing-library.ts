import type { BarcodeDetectorCtor } from "./barcode-reader";

// One function for good: the library keeps its loaded WebAssembly only while
// the overrides compare equal, and a new load fails with no signal.
function locateFile(path: string, prefix: string): string {
  return path.endsWith(".wasm") ? `/zxing/${path}` : `${prefix}${path}`;
}

/**
 * Loads the bundled decoder on demand (it is large) and points it at the
 * WebAssembly file the app serves from /zxing. Every app that scans runs
 * `pwa-kit-copy-zxing` before dev and build to put the file there.
 */
export async function loadZxingLibrary(): Promise<BarcodeDetectorCtor> {
  const library = await import("barcode-detector/ponyfill");
  library.prepareZXingModule({ overrides: { locateFile } });
  return library.BarcodeDetector as unknown as BarcodeDetectorCtor;
}
