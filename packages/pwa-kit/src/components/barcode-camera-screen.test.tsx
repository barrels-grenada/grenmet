// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BarcodeCamera } from "./barcode-camera";

vi.mock("../lib/barcode-reader", () => ({
  browserDetector: () => null,
  createBarcodeReader: () =>
    Promise.resolve({ detect: () => Promise.resolve([]), source: "app" }),
}));
vi.mock("../lib/report-error", () => ({ reportError: vi.fn() }));

const FORMATS = ["qr_code"] as const;
const RE_BLOCKED = /Camera access is blocked/u;

const wholeScreen = {
  byHand: <p>Another way in</p>,
  leading: <button type="button">Back</button>,
  light: "Light",
  retry: "Try again",
  title: <h2>Point at the label</h2>,
};

/** A camera whose stream and light the test can look at. */
function camera(torch = true) {
  const track = {
    applyConstraints: vi.fn(() => Promise.resolve()),
    getCapabilities: () => (torch ? { torch: true } : {}),
    stop: vi.fn(),
  };
  return {
    stream: { getTracks: () => [track], getVideoTracks: () => [track] },
    track,
  };
}

function giveCamera(getUserMedia: () => Promise<unknown>) {
  const spy = vi.fn(getUserMedia);
  vi.stubGlobal("isSecureContext", true);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: spy },
  });
  return spy;
}

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

describe("BarcodeCamera on the whole screen", () => {
  it("starts by itself and puts the light button on top", async () => {
    const { stream, track } = camera();
    giveCamera(() => Promise.resolve(stream));
    render(
      <BarcodeCamera formats={FORMATS} onRead={vi.fn()} screen={wholeScreen} />
    );
    const light = await screen.findByRole("button", { name: "Light" });
    expect(light).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(light);
    await waitFor(() => expect(light).toHaveAttribute("aria-pressed", "true"));
    expect(track.applyConstraints).toHaveBeenCalledWith({
      advanced: [{ torch: true }],
    });
  });

  it("offers no light button on a phone whose camera has none", async () => {
    const { stream } = camera(false);
    giveCamera(() => Promise.resolve(stream));
    const view = render(
      <BarcodeCamera formats={FORMATS} onRead={vi.fn()} screen={wholeScreen} />
    );
    await waitFor(() =>
      expect(view.container.querySelector("video")).not.toHaveClass("invisible")
    );
    expect(screen.queryByRole("button", { name: "Light" })).toBeNull();
  });

  it("when the camera is refused, says why, offers a retry and the way by hand", async () => {
    let refused = true;
    const { stream } = camera();
    giveCamera(() =>
      refused
        ? Promise.reject(new DOMException("no", "NotAllowedError"))
        : Promise.resolve(stream)
    );
    render(
      <BarcodeCamera formats={FORMATS} onRead={vi.fn()} screen={wholeScreen} />
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(RE_BLOCKED);
    expect(screen.getByText("Another way in")).toBeInTheDocument();
    refused = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: "Light" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("leaves no camera running when the person goes back before it has started", async () => {
    const { stream, track } = camera();
    let answer: (value: unknown) => void = () => undefined;
    giveCamera(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    );
    const view = render(
      <BarcodeCamera formats={FORMATS} onRead={vi.fn()} screen={wholeScreen} />
    );
    view.unmount();
    answer(stream);
    await waitFor(() => expect(track.stop).toHaveBeenCalled());
  });

  it("starts no camera from an answer that comes while the app is hidden", async () => {
    let hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const turn = (value: boolean) => {
      hidden = value;
      fireEvent(document, new Event("visibilitychange"));
    };
    const first = camera();
    const second = camera();
    const answers: ((value: unknown) => void)[] = [];
    const asked = giveCamera(
      () =>
        new Promise((resolve) => {
          answers.push(resolve);
        })
    );
    const view = render(
      <BarcodeCamera formats={FORMATS} onRead={vi.fn()} screen={wholeScreen} />
    );
    turn(true);
    answers[0]?.(first.stream);
    await waitFor(() => expect(first.track.stop).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Light" })).toBeNull();
    expect(asked).toHaveBeenCalledTimes(1);

    // Back in the app it asks again, and that one stays on.
    turn(false);
    expect(asked).toHaveBeenCalledTimes(2);
    answers[1]?.(second.stream);
    expect(
      await screen.findByRole("button", { name: "Light" })
    ).toBeInTheDocument();
    expect(second.track.stop).not.toHaveBeenCalled();
    view.unmount();
  });

  it("waits for the person when it opens in a hidden app", () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const asked = giveCamera(() => Promise.resolve(camera().stream));
    render(
      <BarcodeCamera formats={FORMATS} onRead={vi.fn()} screen={wholeScreen} />
    );
    expect(asked).not.toHaveBeenCalled();
  });

  it("keeps one camera when React mounts twice", async () => {
    const made: ReturnType<typeof camera>[] = [];
    giveCamera(() => {
      const next = camera();
      made.push(next);
      return Promise.resolve(next.stream);
    });
    render(
      <StrictMode>
        <BarcodeCamera
          formats={FORMATS}
          onRead={vi.fn()}
          screen={wholeScreen}
        />
      </StrictMode>
    );
    await screen.findByRole("button", { name: "Light" });
    const running = made.filter(
      ({ track }) => track.stop.mock.calls.length === 0
    );
    expect(running).toHaveLength(1);
  });
});
