// @vitest-environment jsdom
import { takeInstallPrompt } from "@barrelsgd/pwa-kit/lib/install-prompt";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PairingWelcome } from "@/components/pairing-screens";

const INSTALL_CARD = { name: "Install the scanner" };
const ONE_TAP = "Add the scanner to your home screen to open it in one tap.";
const HOME_SCREEN = /Home Screen/iu;
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const IPAD =
  "Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const IPAD_AS_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

function onIphone() {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPHONE);
}

function onIpad() {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPAD);
}

/** iPadOS reports itself as a Mac; the touch screen gives it away. */
function onIpadAsMac() {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPAD_AS_MAC);
  // jsdom has no maxTouchPoints of its own; afterEach removes this one.
  Object.defineProperty(navigator, "maxTouchPoints", {
    configurable: true,
    value: 5,
  });
}

/** Chrome offers its install prompt. Returns the prompt, to count its calls. */
function browserOffersInstall() {
  const prompt = vi.fn(async () => undefined);
  act(() => {
    window.dispatchEvent(
      Object.assign(new Event("beforeinstallprompt"), { prompt })
    );
  });
  return prompt;
}

function standalone(value: boolean) {
  window.matchMedia = vi.fn(
    () => ({ matches: value }) as unknown as MediaQueryList
  );
}

beforeEach(() => {
  localStorage.clear();
  standalone(false);
});

afterEach(() => {
  cleanup();
  // A browser install prompt left waiting by one test must not reach the next.
  takeInstallPrompt();
  Reflect.deleteProperty(navigator, "maxTouchPoints");
  vi.restoreAllMocks();
});

describe("the pairing screen on iPhone and iPad", () => {
  // An installed iPhone or iPad app cannot be paired (no way to hand it the
  // pairing link, nowhere to type a code), so installing is never offered.
  it.each([
    ["iPhone", onIphone],
    ["iPad", onIpad],
    ["an iPad that reports itself as a Mac", onIpadAsMac],
  ])("shows no install card on %s", (_name, platform) => {
    platform();
    render(<PairingWelcome badLink={false} />);

    expect(screen.queryByRole("region", INSTALL_CARD)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.queryByText(HOME_SCREEN)).toBeNull();
    // How to pair is still there.
    expect(screen.getByText("Pair this phone")).toBeInTheDocument();
    // Nothing is kept for a hint that never shows.
    expect(localStorage.length).toBe(0);
  });

  it("shows no install card on iPhone even if a browser prompt were to arrive", () => {
    onIphone();
    render(<PairingWelcome badLink={false} />);
    browserOffersInstall();
    expect(screen.queryByRole("region", INSTALL_CARD)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("the install card on the pairing screen, Android and desktop Chrome", () => {
  it("offers one-tap install once the browser has offered it", () => {
    const prompt = browserOffersInstall();
    render(<PairingWelcome badLink={false} />);

    const card = screen.getByRole("region", INSTALL_CARD);
    expect(card).toHaveTextContent(ONE_TAP);
    expect(within(card).queryAllByRole("listitem")).toHaveLength(0);
    // How to pair is still on the page, above the card.
    expect(screen.getByText("Pair this phone")).toBeInTheDocument();

    fireEvent.click(within(card).getByRole("button", { name: "Install" }));
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it("shows nothing while the browser has not offered to install", () => {
    render(<PairingWelcome badLink={false} />);
    expect(screen.queryByRole("region", INSTALL_CARD)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();

    // The browser's offer can arrive later, while the screen is open.
    browserOffersInstall();
    expect(screen.getByRole("region", INSTALL_CARD)).toBeVisible();
  });

  it("goes away with Not now and stays away on the next opening", () => {
    browserOffersInstall();
    const first = render(<PairingWelcome badLink={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("region", INSTALL_CARD)).toBeNull();
    first.unmount();

    render(<PairingWelcome badLink={false} />);
    expect(screen.queryByRole("region", INSTALL_CARD)).toBeNull();
    expect(screen.getByText("Pair this phone")).toBeInTheDocument();
  });

  it("shows nothing in the installed app", () => {
    standalone(true);
    browserOffersInstall();
    render(<PairingWelcome badLink={false} />);
    expect(screen.queryByRole("region", INSTALL_CARD)).toBeNull();
  });
});
