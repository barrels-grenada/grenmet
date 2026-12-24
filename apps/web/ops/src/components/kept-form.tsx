"use client";

import { useRef, useState } from "react";
import { goTo, nextPage } from "@/lib/next-page";

/**
 * A plain form that keeps what was typed when the server refuses it. Without
 * scripts it posts like any form; with them it sends the same fields, shows the
 * reason beside the buttons and leaves the text where it is.
 */
export function KeptForm({
  action,
  children,
  className,
}: Readonly<{
  action: string;
  children: React.ReactNode;
  className?: string;
}>) {
  const [message, setMessage] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  // State arrives one render late; the ref stops a second press at once.
  const sending = useRef(false);

  async function send(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setMessage(null);
    const form = event.currentTarget;
    const { submitter } = event.nativeEvent;
    const typed = () => JSON.stringify([...new FormData(form, submitter)]);
    const data = new FormData(form, submitter);
    const sent = typed();
    try {
      const response = await fetch(action, {
        body: JSON.stringify(Object.fromEntries(data)),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      const body = (await response.json().catch(() => null)) as {
        kind?: string;
        message?: string;
        to?: string;
      } | null;
      if (body?.kind === "ok" && typed() !== sent) {
        setSaved(true);
        setMessage(
          "Saved as it was when you pressed the button. What you typed after that is not saved: copy it, then read the page again."
        );
        sending.current = false;
        setBusy(false);
        return;
      }
      if (body?.kind === "ok") {
        goTo(nextPage(body.to, window.location.href));
        return;
      }
      setSaved(body?.kind === "partial");
      setMessage(
        response.status === 401
          ? "Your session ended. Copy your text, then sign in again."
          : (body?.message ?? "That did not go through. Try again.")
      );
    } catch {
      setMessage(
        "No answer came back. Check your connection, then read the page again before you retry."
      );
    }
    sending.current = false;
    setBusy(false);
  }

  return (
    <form
      action={action}
      aria-busy={busy}
      className={className}
      method="post"
      onSubmit={send}
    >
      {children}
      {message ? (
        <p
          className="border-destructive rounded-md border px-4 py-3"
          role="alert"
        >
          {message}{" "}
          {saved ? (
            <button
              className="min-h-11 underline underline-offset-2"
              onClick={() => window.location.reload()}
              type="button"
            >
              Read the page again
            </button>
          ) : null}
        </p>
      ) : null}
    </form>
  );
}
