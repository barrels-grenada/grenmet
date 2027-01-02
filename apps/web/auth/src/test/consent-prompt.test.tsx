// @vitest-environment jsdom
// The shared privacy prompt (#2703). It lives in @barrelsgd/ui, which has no
// browser test environment, so its component tests run here, beside the
// analytics provider's.
import {
  ASK_AFTER_INTERACTION_MS,
  ASK_AFTER_MS,
  CONSENT_COPY,
  ConsentPrompt,
  PrivacyChoicesButton,
} from "@barrelsgd/ui/components/consent-prompt";
import { writeBrowserCookie } from "@barrelsgd/ui/lib/browser-cookie";
import {
  CONSENT_COOKIE,
  CONSENT_LOCAL_KEY,
  CONSENT_MAX_AGE_MS,
  CONSENT_VERSION,
} from "@barrelsgd/ui/lib/consent";
import {
  analyticsAllowed,
  forgetDeclineInMemory,
  readConsent,
  readSavedConsent,
  setRegionDefault,
} from "@barrelsgd/ui/lib/consent-store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@barrelsgd/ui/lib/browser-cookie", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@barrelsgd/ui/lib/browser-cookie")>();
  return { writeBrowserCookie: vi.fn(actual.writeBrowserCookie) };
});

const realCookieWriter = await vi.importActual<
  typeof import("@barrelsgd/ui/lib/browser-cookie")
>("@barrelsgd/ui/lib/browser-cookie");

const REGION = { name: "Privacy choices" } as const;
const SIX_MONTHS_SECONDS = 183 * 24 * 60 * 60;

type SignalName =
  | "globalPrivacyControl"
  | "doNotTrack"
  | "msDoNotTrack"
  | "windowDoNotTrack";

function signal(name: SignalName, value: unknown) {
  if (name === "windowDoNotTrack") {
    Object.defineProperty(window, "doNotTrack", { value, configurable: true });
    return;
  }
  Object.defineProperty(navigator, name, { value, configurable: true });
}

function show(privacyHref: string | undefined = "https://barrels.gd/privacy") {
  return render(
    <>
      <main>
        <p>Content</p>
        <PrivacyChoicesButton />
      </main>
      <ConsentPrompt privacyHref={privacyHref} />
    </>
  );
}

function wait(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function reopen() {
  const link = screen.getByRole("button", { name: "Privacy choices" });
  link.focus();
  fireEvent.click(link);
  return link;
}

function prompt() {
  return screen.queryByRole("region", REGION);
}

beforeEach(() => {
  vi.useFakeTimers();
  forgetDeclineInMemory();
  setRegionDefault(null);
  document.body.style.paddingBottom = "";
  localStorage.clear();
  writeBrowserCookie(`${CONSENT_COOKIE}=; Max-Age=0; Path=/`);
  vi.mocked(writeBrowserCookie).mockClear();
  signal("globalPrivacyControl", false);
  signal("doNotTrack", null);
  signal("msDoNotTrack", undefined);
  signal("windowDoNotTrack", undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mockPromptHeight(height: number) {
  return vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(DOMRect.fromRect({ height }));
}

describe("when it asks", () => {
  it("stays out of the way until the page has been usable for a few seconds", () => {
    show();
    expect(screen.getByText("Content")).toBeVisible();
    expect(prompt()).toBeNull();
    wait(ASK_AFTER_MS - 1);
    expect(prompt()).toBeNull();
    wait(1);
    expect(prompt()).toBeVisible();
  });

  it("asks shortly after the first interaction, never under the tap itself", () => {
    show();
    fireEvent.pointerDown(document.body);
    expect(prompt()).toBeNull();
    wait(ASK_AFTER_INTERACTION_MS - 1);
    expect(prompt()).toBeNull();
    wait(1);
    expect(prompt()).toBeVisible();
  });

  it.each(["keydown", "scroll"] as const)(
    "counts %s as an interaction",
    (name) => {
      show();
      fireEvent(window, new Event(name));
      wait(ASK_AFTER_INTERACTION_MS);
      expect(prompt()).toBeVisible();
    }
  );

  it("does not take focus or block the page when it asks", () => {
    show();
    const link = screen.getByRole("button", { name: "Privacy choices" });
    link.focus();
    wait(ASK_AFTER_MS);
    expect(prompt()).toBeVisible();
    expect(link).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(prompt()).not.toHaveAttribute("aria-modal");
  });

  it("asks again six months after an Accept, and not again after a Decline", () => {
    for (const [answer, asksAgain] of [
      ["Accept", true],
      ["Decline", false],
    ] as const) {
      const { unmount } = show();
      wait(ASK_AFTER_MS);
      fireEvent.click(screen.getByRole("button", { name: answer }));
      expect(prompt()).toBeNull();
      unmount();

      show();
      wait(ASK_AFTER_MS);
      expect(prompt()).toBeNull();
      cleanup();

      vi.setSystemTime(Date.now() + CONSENT_MAX_AGE_MS);
      show();
      wait(ASK_AFTER_MS);
      expect(prompt() !== null).toBe(asksAgain);
      expect(readSavedConsent()).toBe(asksAgain ? null : "declined");
      cleanup();
      localStorage.clear();
      // biome-ignore lint/suspicious/noDocumentCookie: the test clears the shared choice.
      document.cookie = `${CONSENT_COOKIE}=; Max-Age=0; Path=/`;
      forgetDeclineInMemory();
    }
  });

  it("honours a choice made on another Barrels site (the shared cookie alone)", () => {
    writeBrowserCookie(
      `${CONSENT_COOKIE}=${CONSENT_VERSION}.accepted.${Date.now() - 1000}; Path=/`
    );
    expect(localStorage.getItem(CONSENT_LOCAL_KEY)).toBeNull();
    show();
    wait(ASK_AFTER_MS);
    expect(prompt()).toBeNull();
    expect(readConsent()).toBe("accepted");
  });

  it("closes when the choice arrives from another tab while it is asking", () => {
    show();
    wait(ASK_AFTER_MS);
    expect(prompt()).toBeVisible();
    localStorage.setItem(
      CONSENT_LOCAL_KEY,
      JSON.stringify({
        value: "declined",
        expires: Date.now() + CONSENT_MAX_AGE_MS,
      })
    );
    fireEvent(window, new Event("storage"));
    expect(prompt()).toBeNull();
  });

  it.each([
    ["Global Privacy Control", "globalPrivacyControl", true],
    ["Do Not Track", "doNotTrack", "1"],
    ["Do Not Track as yes (old Firefox)", "doNotTrack", "yes"],
    ["Do Not Track on window (old Safari)", "windowDoNotTrack", "1"],
    ["Do Not Track from Microsoft browsers", "msDoNotTrack", "1"],
  ] as const)(
    "treats %s as Decline and does not ask",
    (_label, name, value) => {
      signal(name, value);
      show();
      fireEvent.pointerDown(document.body);
      wait(ASK_AFTER_MS);
      expect(prompt()).toBeNull();
      expect(readConsent()).toBe("declined");
      // Nothing was stored on the person's behalf.
      expect(readSavedConsent()).toBeNull();
      expect(writeBrowserCookie).not.toHaveBeenCalled();
    }
  );
});

describe("what it shows", () => {
  it("is one line, two equal buttons and a Details link, with no second layer", () => {
    show("/privacy");
    wait(ASK_AFTER_MS);
    const region = screen.getByRole("region", REGION);
    expect(region).toHaveTextContent(CONSENT_COPY);
    expect(CONSENT_COPY).toBe(
      "We use analytics to see what works and improve Barrels."
    );
    const buttons = screen
      .getAllByRole("button")
      .filter((button) => region.contains(button));
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Accept",
      "Decline",
    ]);
    const [accept, decline] = buttons;
    expect(decline?.className).toBe(accept?.className);
    expect(accept).toBeEnabled();
    expect(decline).toBeEnabled();
    expect(screen.getByRole("link", { name: "Details" })).toHaveAttribute(
      "href",
      "/privacy"
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
    // Outside any transformed layout, so `fixed` holds on phones.
    expect(region.parentElement).toBe(document.body);
  });

  it("leaves the Details link out on a site with no privacy page yet", () => {
    render(<ConsentPrompt />);
    wait(ASK_AFTER_MS);
    expect(prompt()).toBeVisible();
    expect(screen.queryByRole("link", { name: "Details" })).toBeNull();
  });

  it("moves with CSS only and stands still for reduced motion", () => {
    show();
    wait(ASK_AFTER_MS);
    const classes = prompt()?.className ?? "";
    expect(classes).toContain("transition-");
    expect(classes).toContain("motion-reduce:transition-none");
    expect(prompt()).not.toHaveAttribute("style");
  });
});

describe("choosing", () => {
  it("stores Accept in the cookie and the local key, with nothing personal", () => {
    vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
    const now = Date.now();
    show();
    wait(ASK_AFTER_MS);
    const decidedAt = Date.now();
    expect(decidedAt).toBe(now + ASK_AFTER_MS);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(prompt()).toBeNull();
    expect(readConsent()).toBe("accepted");
    // jsdom is http://localhost: a host-only cookie, without Secure.
    expect(writeBrowserCookie).toHaveBeenCalledExactlyOnceWith(
      `${CONSENT_COOKIE}=${CONSENT_VERSION}.accepted.${decidedAt}; Max-Age=${SIX_MONTHS_SECONDS}; Path=/; SameSite=Lax`
    );
    expect(document.cookie).toBe(
      `${CONSENT_COOKIE}=${CONSENT_VERSION}.accepted.${decidedAt}`
    );
    expect(
      JSON.parse(localStorage.getItem(CONSENT_LOCAL_KEY) ?? "null")
    ).toEqual({ value: "accepted", expires: decidedAt + CONSENT_MAX_AGE_MS });
    expect(localStorage.length).toBe(1);
  });

  it("stores Decline the same way", () => {
    show();
    wait(ASK_AFTER_MS);
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(readSavedConsent()).toBe("declined");
    expect(document.cookie).toContain(`${CONSENT_VERSION}.declined.`);
  });

  it("keeps the choice when storage is blocked, through the cookie", () => {
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    show();
    wait(ASK_AFTER_MS);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    setItem.mockRestore();
    expect(localStorage.getItem(CONSENT_LOCAL_KEY)).toBeNull();
    expect(readConsent()).toBe("accepted");
  });

  it("is dismissed with Escape without storing a choice", () => {
    show();
    wait(ASK_AFTER_MS);
    // Escape elsewhere on the page belongs to the page.
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(prompt()).toBeVisible();
    const accept = screen.getByRole("button", { name: "Accept" });
    accept.focus();
    fireEvent.keyDown(accept, { key: "Escape" });
    expect(prompt()).toBeNull();
    expect(readSavedConsent()).toBeNull();
  });
});

describe("a site that sets no cookie of its own", () => {
  it("keeps the choice in the local key only", () => {
    render(<ConsentPrompt localOnly />);
    wait(ASK_AFTER_MS);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(writeBrowserCookie).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
    expect(readConsent()).toBe("accepted");
    expect(localStorage.getItem(CONSENT_LOCAL_KEY)).not.toBeNull();
  });

  it("still honours a choice made on another Barrels site", () => {
    writeBrowserCookie(
      `${CONSENT_COOKIE}=${CONSENT_VERSION}.declined.${Date.now() - 1000}; Path=/`
    );
    vi.mocked(writeBrowserCookie).mockClear();
    render(<ConsentPrompt localOnly />);
    wait(ASK_AFTER_MS);
    expect(prompt()).toBeNull();
    expect(readConsent()).toBe("declined");
    expect(writeBrowserCookie).not.toHaveBeenCalled();
  });
});

describe("when the browser refuses to store the choice", () => {
  /** Blocks both writes; the returned function lets them through again. */
  function refuseStorage() {
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    vi.mocked(writeBrowserCookie).mockImplementation(() => {
      throw new Error("blocked");
    });
    return () => {
      setItem.mockRestore();
      vi.mocked(writeBrowserCookie).mockImplementation(
        realCookieWriter.writeBrowserCookie
      );
    };
  }

  it("holds a Decline for this page all the same", () => {
    show();
    wait(ASK_AFTER_MS);
    const allow = refuseStorage();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    allow();
    expect(writeBrowserCookie).toHaveBeenCalledTimes(1);
    expect(document.cookie).toBe("");
    expect(localStorage.length).toBe(0);
    expect(readConsent()).toBe("declined");
    expect(prompt()).toBeNull();
  });

  it("does not count an Accept that could not be stored", () => {
    show();
    wait(ASK_AFTER_MS);
    const allow = refuseStorage();
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    allow();
    expect(readConsent()).toBeNull();
    expect(prompt()).toBeNull();
  });
});

describe("reopening from the footer link", () => {
  it("opens at once, takes focus, and gives focus back on Close", () => {
    show();
    const link = reopen();
    const region = screen.getByRole("region", REGION);
    expect(region).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(prompt()).toBeNull();
    expect(link).toHaveFocus();
    expect(readSavedConsent()).toBeNull();
  });

  it("withdraws in one tap and says what the choice was", () => {
    show();
    wait(ASK_AFTER_MS);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    const link = reopen();
    expect(screen.getByText("You accepted analytics.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(prompt()).toBeNull();
    expect(readConsent()).toBe("declined");
    expect(link).toHaveFocus();
    reopen();
    expect(screen.getByText("You declined analytics.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(readConsent()).toBe("accepted");
  });

  it("explains a browser signal and cannot turn it into an Accept", () => {
    signal("globalPrivacyControl", true);
    show();
    reopen();
    expect(
      screen.getByText(
        "Your browser asks sites not to track you, so analytics stays off."
      )
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Accept" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(prompt()).toBeNull();
    expect(readConsent()).toBe("declined");
    // The signal already decides: a click stores no record for the person.
    expect(readSavedConsent()).toBeNull();
    expect(writeBrowserCookie).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });

  it("keeps an earlier Accept untouched under a signal, and off while it lasts", () => {
    show();
    wait(ASK_AFTER_MS);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    const stored = document.cookie;
    vi.mocked(writeBrowserCookie).mockClear();
    signal("doNotTrack", "1");
    expect(readConsent()).toBe("declined");
    reopen();
    expect(screen.getByRole("button", { name: "Accept" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(writeBrowserCookie).not.toHaveBeenCalled();
    expect(document.cookie).toBe(stored);
    expect(readConsent()).toBe("declined");
  });

  it("does not ask again on a timer once the person has opened it themselves", () => {
    show();
    fireEvent.pointerDown(document.body);
    reopen();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(prompt()).toBeNull();
    wait(ASK_AFTER_MS);
    expect(prompt()).toBeNull();
    expect(readSavedConsent()).toBeNull();
  });

  it("uses the label an app gives it", () => {
    render(<PrivacyChoicesButton>Change my choice</PrivacyChoicesButton>);
    expect(
      screen.getByRole("button", { name: "Change my choice" })
    ).toHaveAttribute("type", "button");
  });
});

describe("the starting point by region (#3995)", () => {
  it("allows analytics before any choice outside the EU and UK, and still asks", () => {
    render(<ConsentPrompt regionDefault="accepted" />);
    expect(analyticsAllowed()).toBe(true);
    expect(readSavedConsent()).toBeNull();
    wait(ASK_AFTER_MS);
    expect(prompt()).toBeVisible();
  });

  it("keeps analytics off inside the EU and UK until Accept", () => {
    render(<ConsentPrompt regionDefault="declined" />);
    expect(analyticsAllowed()).toBe(false);
    wait(ASK_AFTER_MS);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(analyticsAllowed()).toBe(true);
  });

  it("lets a Decline override an accepted start", () => {
    render(<ConsentPrompt regionDefault="accepted" />);
    wait(ASK_AFTER_MS);
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(analyticsAllowed()).toBe(false);
  });

  it("turns an accepted start off under Global Privacy Control", () => {
    signal("globalPrivacyControl", true);
    render(<ConsentPrompt regionDefault="accepted" />);
    expect(analyticsAllowed()).toBe(false);
  });
});

describe("what the reopened popup says about a region default (#3995)", () => {
  it("does not claim an Accept the person never made", () => {
    show();
    cleanup();
    render(
      <>
        <PrivacyChoicesButton />
        <ConsentPrompt regionDefault="accepted" />
      </>
    );
    reopen();
    expect(screen.queryByText("You accepted analytics.")).toBeNull();
    expect(
      screen.getByText("Analytics is on until you decline.")
    ).toBeVisible();
  });

  it("says analytics is off until you accept inside the EU and UK", () => {
    render(
      <>
        <PrivacyChoicesButton />
        <ConsentPrompt regionDefault="declined" />
      </>
    );
    reopen();
    expect(
      screen.getByText("Analytics is off until you accept.")
    ).toBeVisible();
  });
});

describe("room for form buttons by viewport (#3995)", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 639px)",
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps any padding the page already had", () => {
    document.body.style.paddingBottom = "10px";
    mockPromptHeight(100);
    show();
    wait(ASK_AFTER_MS);
    expect(document.body.style.paddingBottom).toBe("110px");
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(document.body.style.paddingBottom).toBe("10px");
  });

  it("reserves the popup's height under the page while open, and gives it back", () => {
    mockPromptHeight(120);
    show();
    wait(ASK_AFTER_MS);
    expect(document.body.style.paddingBottom).toBe("120px");
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(document.body.style.paddingBottom).toBe("");
  });

  it("keeps the desktop page padding while the prompt is open", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    document.body.style.paddingBottom = "10px";
    mockPromptHeight(100);

    show();
    wait(ASK_AFTER_MS);
    expect(prompt()).toBeVisible();
    expect(document.body.style.paddingBottom).toBe("10px");

    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(document.body.style.paddingBottom).toBe("10px");
  });
});

describe("document scroll padding", () => {
  const root = document.documentElement;
  const bottom = "scroll-padding-bottom";

  afterEach(() => {
    root.removeAttribute("style");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("updates document scroll padding on window resize without an observer", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    root.style.scrollPaddingTop = "5rem";
    const rect = mockPromptHeight(96.5);
    show();
    expect(root.style.scrollPaddingBottom).toBe("");
    wait(ASK_AFTER_MS);
    expect(getComputedStyle(root).scrollPaddingBottom).toBe("97px");

    rect.mockReturnValue(DOMRect.fromRect({ height: 120 }));
    fireEvent(window, new Event("resize"));
    expect(getComputedStyle(root).scrollPaddingBottom).toBe("120px");

    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(root.style.scrollPaddingBottom).toBe("");
    expect(root.style.scrollPaddingTop).toBe("5rem");
  });

  it("keeps the larger clearance as the prompt and tab bar change", () => {
    let notifyResize: (() => void) | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = vi.fn();
        disconnect = disconnect;
        constructor(callback: () => void) {
          notifyResize = callback;
        }
      }
    );
    root.style.setProperty("--admin-tab-bar-clearance", "80px");
    render(<style>{"html { scroll-padding-bottom: 90px; }"}</style>);
    const rect = mockPromptHeight(64);
    show();
    wait(ASK_AFTER_MS);
    expect(getComputedStyle(root).scrollPaddingBottom).toBe("90px");

    root.style.setProperty("--admin-tab-bar-clearance", "96px");
    expect(getComputedStyle(root).scrollPaddingBottom).toBe("96px");

    rect.mockReturnValue(DOMRect.fromRect({ height: 120 }));
    act(() => notifyResize?.());
    expect(getComputedStyle(root).scrollPaddingBottom).toBe("120px");

    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(disconnect).toHaveBeenCalledOnce();
    expect(getComputedStyle(root).scrollPaddingBottom).toBe("90px");
  });

  it("restores the earlier inline scroll padding on unmount", () => {
    root.style.setProperty(bottom, "2rem", "important");
    mockPromptHeight(100);
    const { unmount } = show();
    wait(ASK_AFTER_MS);
    expect(getComputedStyle(root).scrollPaddingBottom).toBe("100px");

    unmount();
    expect(root.style.getPropertyValue(bottom)).toBe("2rem");
    expect(root.style.getPropertyPriority(bottom)).toBe("important");
  });
});
