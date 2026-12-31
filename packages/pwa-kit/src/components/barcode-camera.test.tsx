// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BarcodeCamera, DEFAULT_CAMERA_TEXT } from "./barcode-camera";

const { detect } = vi.hoisted(() => ({
  detect: vi.fn(() => Promise.resolve([{ rawValue: "TICKET-1" }])),
}));
vi.mock("../lib/barcode-reader", () => ({
  browserDetector: () => null,
  createBarcodeReader: () => Promise.resolve({ detect, source: "app" }),
}));

/** A phone camera the test can look at; each start hands out a new stream. */
function giveCamera() {
  const stops: ReturnType<typeof vi.fn>[] = [];
  const getUserMedia = vi.fn((_: MediaStreamConstraints) => {
    const track = { getCapabilities: () => ({}), stop: vi.fn() };
    stops.push(track.stop);
    return Promise.resolve({
      getTracks: () => [track],
      getVideoTracks: () => [track],
    });
  });
  vi.stubGlobal("isSecureContext", true);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, "readyState", "get").mockReturnValue(4);
  return { getUserMedia, stops };
}

function tapStart() {
  fireEvent.click(
    screen.getByRole("button", { name: DEFAULT_CAMERA_TEXT.start })
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

describe("BarcodeCamera", () => {
  it("waits for a tap before it asks for the camera", () => {
    render(<BarcodeCamera onRead={vi.fn()} />);
    expect(
      screen.getByRole("region", { name: DEFAULT_CAMERA_TEXT.region })
    ).toBeInTheDocument();
    expect(screen.getByText(DEFAULT_CAMERA_TEXT.hint)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: DEFAULT_CAMERA_TEXT.start })
    ).toBeInTheDocument();
  });

  it("uses the app's own words", () => {
    render(
      <BarcodeCamera
        onRead={vi.fn()}
        text={{
          ...DEFAULT_CAMERA_TEXT,
          region: "Pass scanner",
          start: "Scan a pass",
        }}
      />
    );
    expect(
      screen.getByRole("region", { name: "Pass scanner" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Scan a pass" })
    ).toBeInTheDocument();
  });

  it("says why the camera cannot start on an address that is not https", () => {
    vi.stubGlobal("isSecureContext", false);
    const onStart = vi.fn();
    render(<BarcodeCamera onRead={vi.fn()} onStart={onStart} />);
    fireEvent.click(
      screen.getByRole("button", { name: DEFAULT_CAMERA_TEXT.start })
    );
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent(
      DEFAULT_CAMERA_TEXT.insecure
    );
  });

  it("starts on the tap, hands over what it reads, and stops when told", async () => {
    const { getUserMedia, stops } = giveCamera();
    const onRead = vi.fn();
    render(<BarcodeCamera onRead={onRead} />);
    expect(getUserMedia).not.toHaveBeenCalled();
    tapStart();
    await waitFor(() => expect(onRead).toHaveBeenCalledWith("TICKET-1"));
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(stops[0]).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Stop camera" }));
    expect(stops[0]).toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: DEFAULT_CAMERA_TEXT.start })
    ).toBeInTheDocument();
  });

  it("runs only the newest camera after a switch", async () => {
    const { getUserMedia, stops } = giveCamera();
    render(<BarcodeCamera onRead={vi.fn()} />);
    tapStart();
    fireEvent.click(
      await screen.findByRole("button", { name: "Switch camera" })
    );
    await screen.findByRole("button", { name: "Stop camera" });
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(getUserMedia.mock.calls[1]?.[0]).toMatchObject({
      video: { facingMode: { ideal: "user" } },
    });
    expect(stops[0]).toHaveBeenCalled();
    expect(stops[1]).not.toHaveBeenCalled();
  });

  it("leaves no camera running when the panel goes before it has started", async () => {
    const { getUserMedia, stops } = giveCamera();
    const view = render(<BarcodeCamera onRead={vi.fn()} />);
    tapStart();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    view.unmount();
    await waitFor(() => expect(stops[0]).toHaveBeenCalled());
  });
});
