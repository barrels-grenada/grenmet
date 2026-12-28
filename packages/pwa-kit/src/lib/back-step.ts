import { useEffect, useRef } from "react";

/*
 * The phone's Back button and swipe close what is open, as in a native app, and
 * only leave the app from its first screen.
 *
 * Each open screen, sheet or second tab is one step. The browser's history is kept
 * exactly as deep as the number of steps: a step adds an entry, Back takes one off
 * and closes the newest step, and a screen that closes by its own button takes its
 * entry off again. The address never changes, so nothing of the work is in it.
 */

interface Step {
  back: () => void;
}

const steps: Step[] = [];
let moving = false;
let planned = false;
let listening = false;

/** How many entries of ours lie under the one on screen. */
function depth(): number {
  const value: unknown = window.history.state?.pwaStep;
  return typeof value === "number" ? value : 0;
}

/** Makes the history as deep as the open steps, one move at a time. */
function settle(): void {
  if (moving) {
    return; // The move under way settles again when it has arrived.
  }
  const now = depth();
  if (now > steps.length) {
    moving = true;
    window.history.go(steps.length - now);
    return;
  }
  for (let next = now + 1; next <= steps.length; next += 1) {
    window.history.pushState({ pwaStep: next }, "");
  }
}

/** Settles once all screens of this change have opened and closed. */
function plan(): void {
  if (planned) {
    return;
  }
  planned = true;
  setTimeout(() => {
    planned = false;
    settle();
  });
}

function onPop(): void {
  if (!moving) {
    // The person went back. A step that refuses to close (a sale on its way) stays
    // open and gets its entry again when the history settles.
    for (const step of steps.slice(depth()).reverse()) {
      step.back();
    }
  }
  moving = false;
  plan();
}

function listen(): void {
  if (!listening) {
    listening = true;
    window.addEventListener("popstate", onPop);
  }
}

/**
 * While `open`, the phone's Back calls `onBack` instead of leaving the app. `onBack`
 * does what the screen's own back button does.
 */
export function useBackStep(open: boolean, onBack: () => void): void {
  const newest = useRef(onBack);
  useEffect(() => {
    newest.current = onBack;
  });
  useEffect(() => {
    listen();
    plan(); // Also after a reload, which keeps entries of screens now closed.
    if (!open) {
      return;
    }
    const step: Step = { back: () => newest.current() };
    steps.push(step);
    return () => {
      steps.splice(steps.indexOf(step), 1);
      plan();
    };
  }, [open]);
}
