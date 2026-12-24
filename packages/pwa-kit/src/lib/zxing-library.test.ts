import { describe, expect, it, vi } from "vitest";
import { loadZxingLibrary } from "./zxing-library";

const library = vi.hoisted(() => ({
  BarcodeDetector: vi.fn(),
  prepareZXingModule: vi.fn(),
}));
vi.mock("barcode-detector/ponyfill", () => library);

describe("loadZxingLibrary", () => {
  // The library keeps its loaded WebAssembly only while the overrides compare
  // equal, value by value. A new function each time means a new download, and
  // with no signal a scanner that opens and never reads.
  it("hands the decoder the same overrides each time", async () => {
    await loadZxingLibrary();
    await loadZxingLibrary();

    const [first, second] = library.prepareZXingModule.mock.calls.map(
      ([options]) => options.overrides
    );
    expect(second.locateFile).toBe(first.locateFile);
    expect(second.locateFile("zxing_reader.wasm", "/assets/")).toBe(
      "/zxing/zxing_reader.wasm"
    );
  });
});
