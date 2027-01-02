"use client";

import { Button, buttonVariants } from "@barrelsgd/ui/components/ui/button";
import { cn } from "@barrelsgd/ui/lib/utils";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { LockAnswer } from "../lib/session-lock";
import {
  askSession,
  CHECK_SIGN_IN_EVENT,
  SIGN_IN_OPEN_EVENT,
} from "../lib/session-lock";
import type { NavUserSignOut } from "./nav-user";
import { NotYouForm, UnlockForm } from "./unlock-form";

const MINUTE = 60_000;
const LOCK_WARNING_MS = 5 * MINUTE;
const END_WARNING_MS = 10 * MINUTE;
const CHECK_EVERY_MS = 15_000;
const AWAY_MS = 5000;
const VEIL_MS = 3000;
/** How often an API without a lock is asked whether it has one by now. */
const ASK_AGAIN_MS = MINUTE;
/** How long a page stays open when the server has never said when it locks. */
const UNTOLD_IDLE_MS = 60 * MINUTE;
/** Typing is reported at most this often, and sooner once the warning shows. */
const REPORT_EVERY_MS = 5 * MINUTE;
const REPORT_SOON_MS = 10_000;
/** With less left than this, what is sent could still reach an ended sign-in. */
const SEND_NEEDS_MS = 10_000;

const CLOCK = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
});

/** On the cover, to tell its forms from those behind it. */
const COVER_MARK = "data-sign-in-cover";
const FUNCTION_KEY = /^F(?:[1-9]|1[0-2])$/u;
const isOnCover = (target: EventTarget | null) =>
  target instanceof Element && target.closest(`[${COVER_MARK}]`) !== null;

/** What a form holds: also the fields without a name, which only the page reads. */
function contentOf(form: HTMLFormElement): string {
  const held = [...form.elements].map((field) => {
    if (field instanceof HTMLSelectElement) {
      return [...field.selectedOptions].map(({ value }) => value);
    }
    if (field instanceof HTMLTextAreaElement) return field.value;
    if (!(field instanceof HTMLInputElement)) return null;
    const files = [...(field.files ?? [])].map(
      ({ lastModified, name, size }) => [name, size, lastModified]
    );
    return [field.value, field.checked, files];
  });
  return JSON.stringify(held);
}

/** The app's own sign-in and sign-out routes. */
const SIGN_IN_PATHS = "/auth/";
const isSignInForm = (form: HTMLFormElement) =>
  form.getAttribute("action")?.startsWith(SIGN_IN_PATHS) === true;

type Cover = Extract<LockAnswer, { kind: "ended" | "locked" | "other" }>;

interface Watched {
  readonly cover: Cover | null;
  /** Times on this computer's clock; null until the first answer. */
  readonly endsAt: number | null;
  /** How long the page may be left alone: the longest time to the lock seen so far. */
  readonly idleMs: number;
  readonly locksAt: number | null;
  /** The API has no lock yet: the page works as it did before there was one. */
  readonly noLock: boolean;
  readonly now: number;
}

const UNKNOWN: Watched = {
  cover: null,
  endsAt: null,
  idleMs: 0,
  locksAt: null,
  noLock: false,
  now: 0,
};

export interface SignInWatchProps {
  /** The account this page was opened for. */
  readonly account: string;
  /**
   * Cover the page when another account is signed in. Left out by an app whose pages
   * have their own check of the account (`PerAccount`).
   */
  readonly coverOthers?: boolean;
  readonly name: string;
  readonly signOut: NavUserSignOut;
}

/** Covers the page before the server answers, and also when it cannot. */
const COVER_NOW: LockAnswer = {
  kind: "locked",
  passkey: false,
  password: true,
};
const ENDED: LockAnswer = { kind: "ended" };
/**
 * The answers after which a held form is sent. An app that does not cover the page for
 * somebody else ("other") refuses their change itself, and names them.
 */
const GOES_ON = new Set<LockAnswer["kind"]>(["none", "open", "other"]);
const CHANGED_MEANWHILE =
  "Not sent, because something in it changed while we checked your sign-in. Look at it, then send it again.";
const NOT_SENT =
  "Not sent, because we could not check your sign-in. What you typed is still here. Check the connection, then send it again.";

/**
 * What this computer's own clock makes of the page, for the time that the server says
 * nothing. Without a connection somebody at work goes on, until they stop for as long
 * as the lock allows or the sign-in ends.
 */
function coverDue(
  { cover, endsAt, idleMs, locksAt, noLock }: Watched,
  lastInput: number,
  now: number
): LockAnswer | null {
  if (cover || noLock) return null;
  if (endsAt !== null && now >= endsAt) return ENDED;
  if (locksAt === null) {
    return now >= lastInput + UNTOLD_IDLE_MS ? COVER_NOW : null;
  }
  if (now < locksAt) return null;
  // Nobody was here in the minutes before the lock, or not for the whole time since.
  const left =
    lastInput < locksAt - LOCK_WARNING_MS || now >= lastInput + idleMs;
  return left ? COVER_NOW : null;
}

/** Close to the lock or the end, or not known yet. */
function isNear({ endsAt, locksAt, noLock }: Watched, now: number) {
  if (noLock) return false;
  return (
    endsAt === null ||
    locksAt === null ||
    now >= endsAt - END_WARNING_MS ||
    now >= locksAt - LOCK_WARNING_MS
  );
}

/** Whether the page asks by itself where the sign-in stands. */
function isAskDue(watched: Watched, now: number) {
  if (watched.cover || isNear(watched, now)) return true;
  return watched.noLock && now >= watched.now + ASK_AGAIN_MS;
}

/** What the last answer makes of the page. */
function after(
  watched: Watched,
  answer: LockAnswer,
  coverOthers: boolean
): Watched {
  const now = Date.now();
  switch (answer.kind) {
    case "open":
      return {
        cover: null,
        endsAt: now + answer.endsInMs,
        idleMs: Math.max(watched.idleMs, answer.locksInMs),
        locksAt: now + answer.locksInMs,
        noLock: false,
        now,
      };
    case "locked":
    case "ended":
      return { ...watched, cover: answer, noLock: false, now };
    case "none":
      // A page that is covered already stays so: no proof was given.
      return { ...UNKNOWN, cover: watched.cover, noLock: true, now };
    case "other":
      // A covered page never opens for somebody else.
      return {
        ...watched,
        cover: coverOthers || watched.cover ? answer : null,
        noLock: false,
        now,
      };
    default:
      return { ...watched, now };
  }
}

function useWatch(account: string, coverOthers: boolean) {
  const [watched, setWatched] = useState(UNKNOWN);
  /** A form that was held and could not go: what was typed is still only here. */
  const [unsent, setUnsent] = useState<{
    form: HTMLFormElement;
    why: string;
  } | null>(null);
  const latest = useRef(watched);
  const veil = useRef<HTMLDivElement>(null);
  const hideVeil = useCallback(() => {
    const element = veil.current;
    if (!element || element.hidden) return;
    element.hidePopover?.();
    element.hidden = true;
  }, []);
  /** The last press or key; opening the page is the first. */
  const lastInput = useRef(Number.POSITIVE_INFINITY);
  const lastReport = useRef(0);
  /** The number of the last question, and of the last one whose answer was used. */
  const asked = useRef(0);
  const used = useRef(0);
  /** The question asked when somebody last came back: until it is answered, a form waits. */
  const cameBack = useRef(0);

  const apply = useCallback(
    (answer: LockAnswer) => {
      const before = latest.current;
      const next = after(before, answer, coverOthers);
      latest.current = next;
      setWatched(next);
      // The person went on to another page: nothing is waiting to be sent any more.
      setUnsent((held) => (held?.form.isConnected ? held : null));
      if (before.cover && !next.cover) {
        window.dispatchEvent(new Event(SIGN_IN_OPEN_EVENT));
      }
    },
    [coverOthers]
  );
  /** Something known now: an unlock, or the clock. Older questions no longer count. */
  const take = useCallback(
    (answer: LockAnswer) => {
      asked.current += 1;
      used.current = asked.current;
      apply(answer);
    },
    [apply]
  );
  const ask = useCallback(
    async (active: boolean) => {
      asked.current += 1;
      const number = asked.current;
      const answer = await askSession(account, { active });
      // Answers can overtake each other: an older one never replaces a newer one.
      if (number >= used.current) {
        if (answer.kind !== "unknown") used.current = number;
        apply(answer);
      }
      return answer.kind;
    },
    [account, apply]
  );

  useEffect(() => {
    lastInput.current = Math.min(lastInput.current, Date.now());
    const coverIfDue = () => {
      const due = coverDue(latest.current, lastInput.current, Date.now());
      if (due) take(due);
    };
    const check = async () => {
      if (document.hidden) return;
      if (!isAskDue(latest.current, Date.now())) return;
      coverIfDue();
      await ask(false);
    };
    const refused = (event: Event) => {
      // Without a lock the caller sends the person to sign in, as before.
      if (!latest.current.noLock) event.preventDefault();
      ask(false);
    };
    let hiddenAt = document.hidden ? Date.now() : undefined;
    let showTimer: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const element = veil.current;
    const showVeil = () => {
      if (!element?.hidden) return;
      element.hidden = false;
      if (element.showPopover) {
        element.setAttribute("popover", "manual");
        element.showPopover();
      }
    };
    const hide = () => {
      clearTimeout(deadline);
      deadline = undefined;
      hideVeil();
    };
    const back = (event: Event) => {
      if (document.hidden) return;
      const persisted = event instanceof PageTransitionEvent && event.persisted;
      const away = hiddenAt !== undefined && Date.now() - hiddenAt >= AWAY_MS;
      hiddenAt = undefined;
      clearTimeout(showTimer);
      coverIfDue();
      if (deadline !== undefined && !persisted) return;
      const checking =
        coverOthers && (away || persisted) && !latest.current.cover;
      if (checking) {
        showVeil();
        deadline ??= setTimeout(() => {
          deadline = undefined;
          if (!latest.current.cover) hideVeil();
        }, VEIL_MS);
      } else if (!latest.current.cover) {
        hide();
      }
      const answer = ask(false);
      cameBack.current = asked.current;
      const question = cameBack.current;
      if (checking)
        void answer.finally(() => {
          if (question !== cameBack.current || document.hidden) return;
          if (latest.current.cover) {
            clearTimeout(deadline);
            deadline = undefined;
          } else hide();
        });
    };
    const showWhileAway = () => {
      if (!document.hidden) return;
      hide();
      hiddenAt = Date.now();
      clearTimeout(showTimer);
      if (coverOthers && !latest.current.cover) {
        showTimer = setTimeout(showVeil, AWAY_MS);
      }
    };
    const visibility = (event: Event) => {
      if (document.hidden) showWhileAway();
      else back(event);
    };
    const restored = (event: PageTransitionEvent) => {
      if (coverOthers && event.persisted) back(event);
    };
    if (document.hidden) showWhileAway();
    const first = setTimeout(check, 0);
    const timer = setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pageshow", restored);
    window.addEventListener("focus", back);
    window.addEventListener(CHECK_SIGN_IN_EVENT, refused);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      clearTimeout(showTimer);
      hide();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pageshow", restored);
      window.removeEventListener("focus", back);
      window.removeEventListener(CHECK_SIGN_IN_EVENT, refused);
    };
  }, [ask, coverOthers, hideVeil, take]);

  useEffect(() => {
    const act = (event: Event) => {
      const { cover, locksAt } = latest.current;
      if (cover) return;
      const now = Date.now();
      const due = coverDue(latest.current, lastInput.current, now);
      if (due) {
        // Somebody came back before the next check: this press must not act.
        event.stopImmediatePropagation();
        take(due);
        ask(false);
        return;
      }
      lastInput.current = now;
      const soon = locksAt !== null && now >= locksAt - LOCK_WARNING_MS;
      if (now - lastReport.current < (soon ? REPORT_SOON_MS : REPORT_EVERY_MS))
        return;
      lastReport.current = now;
      ask(true);
    };
    const events = ["keydown", "pointerdown"] as const;
    for (const name of events) {
      document.addEventListener(name, act, { capture: true, passive: true });
    }
    return () => {
      for (const name of events) {
        document.removeEventListener(name, act, { capture: true });
      }
    };
  }, [ask, take]);

  useEffect(() => {
    // While the page is covered no press reaches what is behind: the page could be left
    // for another, and what was typed with it.
    const stop = (event: Event) => {
      if (veil.current?.hidden === false) {
        event.stopImmediatePropagation();
        // Tab keeps its place, Escape stays here, and the browser handles its shortcuts.
        const shortcut =
          event instanceof KeyboardEvent &&
          event.key !== "Escape" &&
          (event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            FUNCTION_KEY.test(event.key));
        if (!shortcut) event.preventDefault();
        return;
      }
      if (!latest.current.cover || isOnCover(event.target)) return;
      event.stopImmediatePropagation();
      // The browser's own keys, such as those for reloading, still work.
      if (event.type === "click") event.preventDefault();
    };
    window.addEventListener("click", stop, { capture: true });
    window.addEventListener("keydown", stop, { capture: true });
    return () => {
      window.removeEventListener("click", stop, { capture: true });
      window.removeEventListener("keydown", stop, { capture: true });
    };
  }, []);

  useEffect(() => {
    const waiting = new WeakSet<HTMLFormElement>();
    const checked = new WeakSet<HTMLFormElement>();
    const send = async (
      form: HTMLFormElement,
      submitter: HTMLElement | null
    ) => {
      const pressed = contentOf(form);
      const said = await ask(true);
      waiting.delete(form);
      const { endsAt } = latest.current;
      if (endsAt !== null && Date.now() >= endsAt - SEND_NEEDS_MS) take(ENDED);
      // Covered: it stays as typed, and is sent again after the unlock.
      if (latest.current.cover || !form.isConnected) return;
      if (!GOES_ON.has(said)) {
        setUnsent({ form, why: NOT_SENT });
        return;
      }
      if (contentOf(form) !== pressed) {
        setUnsent({ form, why: CHANGED_MEANWHILE });
        return;
      }
      checked.add(form);
      form.requestSubmit(submitter?.isConnected ? submitter : null);
      // The browser's own check of the fields can stop it without an event.
      checked.delete(form);
    };
    // One that waits is held whatever is known by now: pressed again, it would go twice.
    const isHeld = (form: HTMLFormElement) =>
      !isSignInForm(form) &&
      (waiting.has(form) ||
        used.current < cameBack.current ||
        isNear(latest.current, Date.now()));
    // Before React and before the browser: a form sent as the page locks would come
    // back as a sign-in page, without what was typed.
    const hold = (event: SubmitEvent) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || checked.delete(form)) return;
      if (latest.current.cover) {
        // Only the cover's own forms: Enter can still reach a field behind it.
        if (isOnCover(form)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (!isHeld(form)) {
        setUnsent(null);
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (waiting.has(form)) return;
      waiting.add(form);
      setUnsent(null);
      send(form, event.submitter);
    };
    window.addEventListener("submit", hold, { capture: true });
    return () => window.removeEventListener("submit", hold, { capture: true });
  }, [ask, take]);

  return { ask, hideVeil, take, unsent, veil, watched };
}

/** What is about to happen, or nothing. The end of the sign-in comes first. */
function warningOf({ endsAt, locksAt, now }: Watched) {
  if (endsAt !== null && now >= endsAt - END_WARNING_MS) {
    return {
      stay: false,
      text: `You need to sign in again at ${CLOCK.format(endsAt)}. Save your work before then.`,
    };
  }
  if (locksAt !== null && now >= locksAt - LOCK_WARNING_MS) {
    const minutes = Math.max(1, Math.round((locksAt - now) / MINUTE));
    return {
      stay: true,
      text: `This page locks in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}, because nothing was done for a while. What you typed stays.`,
    };
  }
  return null;
}

const TITLES = {
  ended: "Sign in again",
  locked: "Locked",
  other: "Somebody else is signed in",
} as const;

function showLock(dialog: HTMLDialogElement) {
  if (dialog.open) return;
  try {
    if (dialog.showModal) {
      dialog.showModal();
      return;
    }
  } catch {
    // The dialog can also cover the viewport as an open panel.
  }
  dialog.setAttribute("data-inline-cover", "");
  dialog.setAttribute("open", "");
  dialog
    .querySelector<HTMLElement>(
      'input:not([hidden]):not([type="hidden"]), button:enabled, a[href]'
    )
    ?.focus();
}

/** Covers the whole page. A native modal keeps focus on the sign-in controls. */
function LockScreen({
  account,
  cover,
  name,
  onAnswer,
  onShown,
  signOut,
}: SignInWatchProps & {
  readonly cover: Cover;
  readonly onAnswer: (answer: LockAnswer) => void;
  readonly onShown: () => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const shown = dialog.current;
    // A key pressed here is for the cover only, not for the page's own shortcuts.
    const keep = (event: Event) => event.stopPropagation();
    shown?.addEventListener("keydown", keep);
    return () => shown?.removeEventListener("keydown", keep);
  }, []);
  useLayoutEffect(() => {
    if (dialog.current) showLock(dialog.current);
    onShown();
    // Browsers print a page without its backdrop: what is behind stays off the paper.
    document.body.classList.add("print:invisible");
    return () => document.body.classList.remove("print:invisible");
  }, [onShown]);
  const canUnlock =
    cover.kind === "locked" && (cover.passkey || cover.password);
  return (
    <dialog
      aria-labelledby={title}
      // The width is forced: the shell's centred layout sets one on its children.
      className="bg-background text-foreground pointer-events-auto m-auto w-full max-w-sm! space-y-4 rounded-xl border p-6 backdrop:bg-(--background) data-inline-cover:fixed data-inline-cover:inset-0 data-inline-cover:z-60 data-inline-cover:h-full data-inline-cover:max-w-none! print:visible"
      onCancel={(event) => event.preventDefault()}
      // A browser can close it on a second Escape all the same.
      onClose={() => {
        if (dialog.current) showLock(dialog.current);
      }}
      ref={dialog}
      {...{ [COVER_MARK]: "" }}
    >
      <h2 className="text-xl font-semibold" id={title}>
        {TITLES[cover.kind]}
      </h2>
      {canUnlock ? (
        <>
          <p className="text-muted-foreground text-sm wrap-anywhere">
            {name}, this page is locked because nothing was done for a while.
            What you typed is still here.
          </p>
          <UnlockForm
            account={account}
            name={name}
            onAnswer={onAnswer}
            passkey={cover.passkey}
            password={cover.password}
            signOut={signOut}
          />
        </>
      ) : null}
      {canUnlock || cover.kind === "other" ? null : (
        <>
          <p className="text-muted-foreground text-sm wrap-anywhere">
            {name}, your sign-in has ended. Sign in again in a new tab, then
            come back to this one. What you typed is still here.
          </p>
          <a
            className={cn(buttonVariants(), "min-h-11 w-full")}
            href={`/auth/start?${new URLSearchParams({ account })}`}
            rel="noopener"
            target="_blank"
          >
            Sign in again (opens a new tab)
          </a>
          <NotYouForm name={name} signOut={signOut} />
        </>
      )}
      {cover.kind === "other" ? (
        <>
          <p className="text-muted-foreground text-sm wrap-anywhere">
            This page was opened by {name}. Open it again to work as yourself.
            What {name} typed here is then gone, so ask {name} first.
          </p>
          <Button
            className="min-h-11 w-full"
            onClick={() => window.location.reload()}
            type="button"
          >
            Open it again
          </Button>
        </>
      ) : null}
    </dialog>
  );
}

/**
 * Watches the sign-in of a staff page (ADR-0086): counts typing and clicking as
 * activity, warns before the page locks or the sign-in ends, holds a form that is sent
 * at that moment, or as somebody comes back to the page, until the server has said it is
 * open, and covers the page once it is not. The page behind stays as it is, so unlocking
 * gives back what was typed. The server refuses every read and write while it is locked,
 * whatever this shows.
 */
export function SignInWatch(props: SignInWatchProps) {
  const { ask, hideVeil, take, unsent, veil, watched } = useWatch(
    props.account,
    props.coverOthers === true
  );
  const checking = props.coverOthers ? (
    <div
      className="bg-background text-foreground fixed inset-0 z-60 m-0! size-full max-h-none max-w-none! place-items-center border-0 text-sm print:hidden! [&:not([hidden])]:grid"
      hidden
      ref={veil}
      role="status"
    >
      Checking your sign-in…
    </div>
  ) : null;
  if (watched.cover) {
    return (
      <>
        {checking}
        <LockScreen
          {...props}
          cover={watched.cover}
          onAnswer={take}
          onShown={hideVeil}
        />
      </>
    );
  }
  const warning = warningOf(watched);
  const notSent = unsent ? (
    // Over the page: the button that was pressed can be far below the bar. It takes no
    // press itself, so it neither covers a button nor closes a dialog.
    <p
      className="bg-background text-foreground border-destructive pointer-events-none fixed inset-x-4 bottom-24 z-60 mx-auto max-w-md rounded-xl border p-4 text-sm shadow-lg print:hidden"
      role="alert"
    >
      {unsent.why}
    </p>
  ) : null;
  if (!warning)
    return (
      <>
        {checking}
        {notSent}
      </>
    );
  return (
    <>
      {checking}
      {notSent}
      <div
        className="border-warning bg-warning/10 text-foreground flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2 text-sm lg:px-6"
        role="status"
      >
        <p>{warning.text}</p>
        {warning.stay ? (
          <Button
            className="min-h-9 pointer-coarse:min-h-11"
            onClick={() => ask(true)}
            type="button"
            variant="outline"
          >
            Stay signed in
          </Button>
        ) : null}
      </div>
    </>
  );
}
