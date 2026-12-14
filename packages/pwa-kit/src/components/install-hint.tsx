"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { installAdvice, isIos } from "../lib/install";
import {
  hasInstallPrompt,
  subscribeInstallPrompt,
  takeInstallPrompt,
} from "../lib/install-prompt";
import {
  dismissInstallHint,
  installHintDue,
  recordInstallVisit,
  subscribeInstallState,
} from "../lib/install-state";

function isStandalone(): boolean {
  // Older browsers and test pages may lack matchMedia; then only iPhone's flag counts.
  const displayMode =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  return (
    displayMode || (navigator as { standalone?: boolean }).standalone === true
  );
}

const DEFAULT_BENEFIT =
  "Add this app to your home screen to open it in one tap.";

// Both controls are at least 44 px each way and show a focus outline.
const CONTROL =
  "focus-visible:outline-pwa-text min-h-11 min-w-11 rounded-xl px-4 text-base font-semibold focus-visible:outline-2 focus-visible:outline-offset-2";
const PICTURE =
  "border-pwa-rule bg-pwa-background text-pwa-text flex size-11 shrink-0 items-center justify-center rounded-xl border";

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
const OUT_OF_REACH = "[hidden], [inert], [aria-hidden='true']";

/**
 * The hint is about to go, and the tapped button with it. If that button holds
 * the focus, hand it to the nearest control before the hint (in Shop Keeper,
 * "New sale"), so a keyboard is not sent back to the top of the page. Focus
 * that is anywhere else is left alone, and so is a page with no control before
 * the hint.
 */
function handFocusBack(box: HTMLElement | null): void {
  if (box === null || !box.contains(document.activeElement)) {
    return;
  }
  const before: HTMLElement[] = [];
  // Document order: stop at the hint's own first control.
  for (const control of document.querySelectorAll<HTMLElement>(FOCUSABLE)) {
    if (box.contains(control)) {
      break;
    }
    before.push(control);
  }
  // Nearest first; a control nobody can see or reach is passed over.
  before.reverse().find(isShown)?.focus();
}

/** False for a control that is hidden, inert, or inside something not displayed. */
function isShown(control: HTMLElement): boolean {
  if (
    control.closest(OUT_OF_REACH) !== null ||
    getComputedStyle(control).visibility === "hidden"
  ) {
    return false;
  }
  for (
    let node: HTMLElement | null = control;
    node !== null;
    node = node.parentElement
  ) {
    if (getComputedStyle(node).display === "none") {
      return false;
    }
  }
  return true;
}

interface Phone {
  readonly ios: boolean;
  readonly standalone: boolean;
}

interface InstallHintProps {
  /**
   * Also show from this many visits on (3 is "the third visit"), for an app
   * with no single moment to mark. Left out, only `markInstallValue` counts.
   */
  readonly afterVisits?: number;
  /** Which app this is, such as "shopkeeper". What the hint remembers is kept per app. */
  readonly appId: string;
  /** What installing gives, in one sentence. */
  readonly benefit?: string;
  /**
   * Show from the very first load, with no moment of value. Only for an app
   * whose one safe place to offer installing is before it is set up (the
   * Barrels Scan offers it on its pairing screen, because nothing may
   * appear on its scanning screen at a live gate). "Not now" and its snooze
   * still apply. Every other app leaves this out.
   */
  readonly fromFirstLoad?: boolean;
  /** The box's heading and label, such as "Install the scanner". */
  readonly title: string;
}

/**
 * Offers to put the app on the home screen, but only once the app has been
 * useful: after the app calls `markInstallValue(appId)` (the first sale, the
 * first confirmed booking), or from the `afterVisits`-th visit. It shows
 * nothing on a first load (unless the app sets `fromFirstLoad`), nothing once
 * installed, and nothing for as long as a "Not now" lasts (see
 * `lib/install-state.ts`).
 *
 * Chrome (Android and desktop) gets one Install button that opens the
 * browser's own prompt; if the browser never offered one, nothing shows.
 * iPhone and iPad get the two steps with pictures.
 *
 * It is a plain box in the page: no overlay, no focus trap, and it never takes
 * focus. When it closes with the focus on one of its buttons, the focus goes
 * to the control before it. Put it below the screen's main action, never over
 * it.
 */
export function InstallHint({
  afterVisits,
  appId,
  benefit = DEFAULT_BENEFIT,
  fromFirstLoad = false,
  title,
}: InstallHintProps) {
  const headingId = useId();
  const box = useRef<HTMLElement>(null);
  const canPrompt = useSyncExternalStore(
    subscribeInstallPrompt,
    hasInstallPrompt,
    () => false
  );
  // Read after mount: the server render and the first paint show nothing.
  const [phone, setPhone] = useState<Phone | null>(null);
  const [due, setDue] = useState(false);
  const [closed, setClosed] = useState(false);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    // From the first load: no visits are counted, and none are needed.
    const visitsNeeded = fromFirstLoad ? 0 : afterVisits;
    if (!fromFirstLoad && afterVisits !== undefined) {
      recordInstallVisit(appId, Date.now());
    }
    const refresh = () => {
      const next = installHintDue(appId, Date.now(), visitsNeeded);
      // A "Not now" in another tab hides the hint under a focused button:
      // hand the focus back first, so it does not drop to the page's top.
      if (!next) {
        handFocusBack(box.current);
      }
      setDue(next);
    };
    refresh();
    setPhone({
      ios: isIos(navigator.userAgent, navigator.maxTouchPoints),
      standalone: isStandalone(),
    });
    const onInstalled = () => setInstalled(true);
    window.addEventListener("appinstalled", onInstalled);
    const unsubscribe = subscribeInstallState(refresh);
    return () => {
      window.removeEventListener("appinstalled", onInstalled);
      unsubscribe();
    };
  }, [appId, afterVisits, fromFirstLoad]);

  if (phone === null || !due || closed || installed) {
    return null;
  }
  const advice = installAdvice({
    canPrompt,
    ios: phone.ios,
    standalone: phone.standalone,
  });
  if (advice === "installed" || advice === "none") {
    return null;
  }

  const install = () => {
    // Taking the prompt forgets it, so a second tap cannot open it twice.
    const event = takeInstallPrompt();
    if (event === null) {
      return;
    }
    // With the prompt taken the hint goes: do not leave the focus on nothing.
    handFocusBack(box.current);
    event
      .prompt()
      .then(() => event.userChoice)
      .then((choice) => {
        // "Cancel" in the browser's prompt is a "Not now" too.
        if (choice?.outcome === "dismissed") {
          dismissInstallHint(appId, Date.now());
        }
      })
      .catch(() => undefined);
  };

  const notNow = () => {
    handFocusBack(box.current);
    dismissInstallHint(appId, Date.now());
    // Hidden for this page even where the browser would not keep the choice.
    setClosed(true);
  };

  return (
    <section
      aria-labelledby={headingId}
      className="border-pwa-rule bg-pwa-surface text-pwa-text flex flex-col gap-3 rounded-2xl border p-4 transition-opacity duration-200 motion-reduce:transition-none starting:opacity-0"
      ref={box}
    >
      <h2 className="text-base font-semibold" id={headingId}>
        {title}
      </h2>
      <p className="text-pwa-muted text-base">{benefit}</p>
      {advice === "ios-steps" ? (
        <ol className="flex flex-col gap-2 text-base">
          <li className="flex items-center gap-3">
            <span className={PICTURE}>
              <ShareIcon />
            </span>
            <span>Tap Share in your browser.</span>
          </li>
          <li className="flex items-center gap-3">
            <span className={PICTURE}>
              <AddIcon />
            </span>
            <span>Then tap Add to Home Screen.</span>
          </li>
        </ol>
      ) : null}
      <div className="flex flex-wrap gap-3">
        {advice === "prompt" ? (
          <button
            className={`bg-pwa-accent text-pwa-on-accent ${CONTROL}`}
            onClick={install}
            type="button"
          >
            Install
          </button>
        ) : null}
        <button
          className={`border-pwa-rule text-pwa-text border ${CONTROL}`}
          onClick={notNow}
          type="button"
        >
          Not now
        </button>
      </div>
    </section>
  );
}

/** The Share button as iPhone draws it: an arrow rising out of a box. */
function ShareIcon() {
  return (
    <svg
      aria-hidden="true"
      className="size-6"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.75"
      viewBox="0 0 24 24"
    >
      <path d="M12 3v12" />
      <path d="m8 7 4-4 4 4" />
      <path d="M8 11H6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-2" />
    </svg>
  );
}

/** The "Add to Home Screen" row's picture: a plus in a rounded square. */
function AddIcon() {
  return (
    <svg
      aria-hidden="true"
      className="size-6"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.75"
      viewBox="0 0 24 24"
    >
      <rect height="16" rx="4" width="16" x="4" y="4" />
      <path d="M12 8v8" />
      <path d="M8 12h8" />
    </svg>
  );
}
